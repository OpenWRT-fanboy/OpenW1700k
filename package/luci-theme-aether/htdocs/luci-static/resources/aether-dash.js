'use strict';
'require baseclass';
'require fs';
'require poll';
'require rpc';
'require uci';
'require ui';
'require aether-lib as lib';
'require aether-tiles as tiles';

/* Aether theme: live header for Status -> Overview.
 * Everything shown is read from the router. The one write is "Reserve
 * address", which stages a DHCP host the same way LuCI's lease table does. */

const SLOW = 3;          /* seconds between status refreshes; traffic is read every second */
const WINDOW = 45;       /* seconds of traffic in the stream */
const LAG = 1.25;        /* the stream runs this far behind, so it can glide between samples */
const FLOOR = 4;         /* bottom of the fixed log scale: 10^4 = 10 kbps */
const LINK_HOLD = 15;    /* seconds a port stays on the map after its link drops */
const HOST_HOLD = 30;    /* seconds a wired device keeps its place after it was last seen there */
const WIRED_MAX = 4;     /* devices drawn behind one port (a switch or VMs) */
const SVG = 'http://www.w3.org/2000/svg';
const DOWN = lib.css('cyan'), UP = lib.css('green'), AMBER = lib.css('amber'), ROSE = lib.css('rose'), VIOLET = lib.css('violet'), TEAL = lib.css('teal');

const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });

const callSurvey = rpc.declare({ object: 'iwinfo', method: 'survey', params: [ 'device' ], expect: { results: [] } });
const callPorts = rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts', expect: { result: [] } });
const callSwitch = rpc.declare({ object: 'luci', method: 'getSwconfigPortState', params: [ 'switch' ], expect: { result: [] } });
const callSensors = rpc.declare({ object: 'luci.aether', method: 'sensors', expect: { sensors: [] } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callHosts = rpc.declare({ object: 'luci.aether', method: 'hosts', expect: { hosts: {} } });
const callSfp = rpc.declare({ object: 'luci.aether', method: 'sfp', expect: { sfp: {} } });
/* from luci-proto-wireguard; without it WireGuard still shows, minus peers */
const callWg = rpc.declare({ object: 'luci.wireguard', method: 'getWgInstances', expect: { '': {} } });
/* from mwan3; without it dual-WAN still falls back to link carrier and metric */
const callMwan3 = rpc.declare({ object: 'mwan3', method: 'status', expect: { '': {} } });

/* netifd protocols that are tunnels, and device names of tunnels netifd does not run */
const VPN_PROTO = { wireguard: 'WireGuard', openvpn: 'OpenVPN', vpnc: 'Cisco VPN', openconnect: 'OpenConnect', pptp: 'PPTP', l2tp: 'L2TP', sstp: 'SSTP', gre: 'GRE', gretap: 'GRE' };
const VPN_DEV = [ [ /^wg/, 'WireGuard' ], [ /^tailscale/, 'Tailscale' ], [ /^zt/, 'ZeroTier' ], [ /^(ipsec|vti|xfrm)/, 'IPsec' ], [ /^(tun|tap)/, 'OpenVPN' ] ];

/* selectable recording spans for inline temperature charts (seconds, label) */
const TEMP_WINDOWS = [
	[ 10800, '3h' ],
	[ 3600, '1h' ],
	[ 1800, '30min' ],
	[ 720, '12min' ],
	[ 360, '6min' ],
	[ 180, '3min' ]
];
const TEMP_MAX_AGE = 10800;

function readTempHists() {
	const raw = lib.load('temp.history', null);

	if (!raw)
		return {};

	try {
		const obj = JSON.parse(raw), now = Date.now() / 1000, out = {};

		for (const k in obj) {
			if (!Array.isArray(obj[k]))
				continue;

			const arr = obj[k]
				.filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(+p[0]) && Number.isFinite(+p[1]) && +p[0] >= now - TEMP_MAX_AGE - 300)
				.map((p) => ({ t: +p[0], v: +p[1] / 10 }));

			if (arr.length)
				out[k] = arr;
		}

		return out;
	}
	catch (e) { return {}; }
}

function compactTempHist(arr, now) {
	const cut = now - TEMP_MAX_AGE - 300;
	const out = [];

	for (let i = 0; i < arr.length; i++) {
		const p = arr[i];

		if (p.t < cut)
			continue;

		if (!out.length || i == arr.length - 1) {
			out.push(p);
			continue;
		}

		const prev = out[out.length - 1], age = now - p.t;
		const minStep = age <= 900 ? 2.5 : age <= 3600 ? 15 : 45;

		if (p.t - prev.t >= minStep || Math.abs(p.v - prev.v) >= 0.8)
			out.push(p);
	}

	return out;
}

function writeTempHists(hists) {
	const packed = {};

	for (const k in hists)
		if (hists[k]?.length)
			packed[k] = hists[k].map((p) => [ Math.round(p.t), Math.round(p.v * 10) ]);

	lib.store('temp.history', JSON.stringify(packed));
}

function readTempWindow() {
	const v = +lib.load('temp.window', '180');

	return TEMP_WINDOWS.some(([ s ]) => s == v) ? v : 180;
}

function tempWindowLabel(sec) {
	return (TEMP_WINDOWS.find(([ s ]) => s == sec) || [ 180, '3min' ])[1];
}

/* not 'aether.motion': up to 0.5.2-r1 pausing a graph page stored that too */
const MOTION_KEY = 'aether.overview.motion';

/* The dots are data, not decoration, so they run even when the desktop has
 * animations turned off; the pause button stops them and is remembered. */
function readMotion() {
	try { return localStorage.getItem(MOTION_KEY) != 'off'; }
	catch (e) { return true; }
}

function writeMotion(on) {
	try { localStorage.setItem(MOTION_KEY, on ? 'on' : 'off'); }
	catch (e) { /* storage unavailable: applies to this page only */ }
}
function rate(bits) {
	if (bits >= 1e9) return (bits / 1e9).toFixed(2) + ' Gbps';
	if (bits >= 1e6) return (bits / 1e6).toFixed(1) + ' Mbps';
	if (bits >= 1e3) return (bits / 1e3).toFixed(0) + ' kbps';
	return bits.toFixed(0) + ' bps';
}

function short(bits) {
	if (bits >= 1e9) return (bits / 1e9).toFixed(1) + 'G';
	if (bits >= 1e6) return (bits / 1e6).toFixed(bits < 1e7 ? 1 : 0) + 'M';
	if (bits >= 1e3) return (bits / 1e3).toFixed(0) + 'k';
	return '0';
}

function svg(tag, attrs, text) {
	const el = document.createElementNS(SVG, tag);

	for (const k in attrs)
		el.setAttribute(k, attrs[k]);

	if (text != null)
		el.textContent = text;

	return el;
}

const BANDS = lib.BANDS, BAND_RGB = lib.BAND_RGB;

/* only the local domain is dropped, so cam.garage.lan stays cam.garage */
const hostName = (name) => (name || '').replace(/\.(lan|local|localdomain|home|home\.arpa|internal)$/i, '');

/* "WPA2/WPA3 PSK/SAE" from iwinfo's encryption object */
function security(enc) {
	if (!enc?.enabled)
		return enc ? _('open') : null;

	const wpa = (enc.wpa || []).map((v) => v == 1 ? 'WPA' : 'WPA' + v).join('/');
	const auth = (enc.authentication || []).map((a) => a.toUpperCase()).join('/');

	return [ wpa || (enc.wep ? 'WEP' : null), auth ].filter(Boolean).join(' ') || _('encrypted');
}

/* "866.7 Mbit/s, 80 MHz, HE-MCS 9" from one direction of an assoclist entry */
function rateText(r) {
	if (!r?.rate)
		return null;

	const bits = [ '%.1f Mbit/s'.format(r.rate / 1000) ];

	if (r.mhz)
		bits.push(r.mhz + ' MHz');

	if (r.mcs != null)
		bits.push((r.eht ? 'EHT-' : r.he ? 'HE-' : r.vht ? 'VHT-' : '') + 'MCS ' + r.mcs + (r.nss ? ' ×' + r.nss : ''));

	return bits.join(', ');
}

function clip(s, n) {
	return s.length > n ? s.substr(0, n - 1) + '…' : s;
}

function card(title) {
	const val = E('div', { 'class': 'ae-val' }, [ '–' ]);
	const tag = E('span', { 'class': 'ae-tag' });
	const sub = E('div', { 'class': 'ae-sub' }, [ '\u00a0' ]);
	const bar = E('i');

	return {
		node: E('div', { 'class': 'ae-card' }, [
			E('div', { 'class': 'ae-label' }, [ E('span', {}, [ title ]), tag ]),
			val, sub,
			E('div', { 'class': 'ae-bar' }, [ bar ])
		]),
		set(value, subtitle, label, pct) {
			val.textContent = value;
			sub.textContent = subtitle || '\u00a0';
			tag.textContent = label || '';
			bar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
		}
	};
}

/* interface kind detection for custom SVG icons in the Interfaces tile */
function ifaceKind(iface, devName, dev, sfp) {
	const proto = (iface?.proto || '').toLowerCase();
	const name = (iface?.interface || devName || '').toLowerCase();
	const dname = (devName || '').toLowerCase();

	/* a copper module keeps the copper jack, as in the Ports tile */
	if (sfp?.[devName]?.copper)
		return 'ethernet';

	if (sfp?.[devName] || /^sfp/i.test(dname) || /fibre|fiber|sfp/i.test(dev?.link?.port || ''))
		return 'sfp';

	if (dev?.devtype == 'wwan' || /^(xmm|qmi|mbim|ncm|modemmanager|3g|wwan|qmodem)$/.test(proto) ||
		/^(wwan|rmnet|ccmni|3g-|lte)/.test(dname) || /(^|[_-])(lte|wwan|4g|5g|modem)($|[_-])/.test(name))
		return 'wwan';

	if (VPN_PROTO[proto] || VPN_DEV.some(([ re ]) => re.test(dname)))
		return 'vpn';

	if (dev?.devtype == 'usb' || /^(usb|rndis|enx)/.test(dname))
		return 'usb';

	if (dev?.wireless || /^(phy\d+-|wlan|wl\d)/.test(dname))
		return 'wifi';

	if (dev?.devtype == 'bridge' || /^br-/.test(dname))
		return 'bridge';

	if (dev?.devtype == 'vlan' || /\.\d+$/.test(dname) || /^(pppoe|ppp)$/.test(proto))
		return 'vlan';

	return 'ethernet';
}

function ifaceKindLabel(kind, proto, mod) {
	if (kind == 'sfp') return mod?.name ? 'SFP ' + mod.name : 'SFP';
	if (kind == 'wwan') return 'LTE / WWAN';
	if (kind == 'vpn') return VPN_PROTO[proto] || 'VPN';
	if (kind == 'usb') return 'USB';
	if (kind == 'wifi') return 'Wi-Fi';
	if (kind == 'bridge') return _('Bridge');
	if (kind == 'vlan') return proto == 'pppoe' ? 'PPPoE' : 'VLAN';
	return 'Ethernet';
}

function ifaceColor(kind, up, speed) {
	if (!up) return 'var(--ae-jack-off)';
	if (kind == 'wwan') return DOWN;
	if (kind == 'vpn') return VIOLET;
	if (kind == 'wifi') return TEAL;
	if (kind == 'usb') return speed >= 1000 ? UP : AMBER;
	if (kind == 'bridge') return UP;
	return speed >= 2500 ? DOWN : speed >= 1000 ? UP : AMBER;
}

function drawIfaceSvg(kind, up, color, speed, isSc, isUpstream) {
	const pic = svg('svg', { viewBox: '0 0 80 98', 'aria-hidden': 'true' });
	const line = 'rgba(var(--ae-line-rgb), .35)';
	const pin = up ? 'var(--ae-pin)' : 'var(--ae-pin-off)';

	pic.appendChild(svg('rect', { x: 8, y: 4, width: 64, height: 54, rx: 7, fill: 'var(--ae-node)', stroke: color, 'stroke-width': 1.6, 'stroke-opacity': up ? .85 : 1 }));

	if (kind == 'wwan') {
		pic.appendChild(svg('rect', { x: 15, y: 19, width: 50, height: 32, rx: 3, fill: 'var(--ae-jack)', stroke: line }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('rect', { x: 17, y: 21, width: 46, height: 28, rx: 2, fill: color, 'fill-opacity': .14 }));
			pic.appendChild(svg('path', { d: 'M29 45V30 M25 45h8', stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('circle', { cx: 29, cy: 28, r: 2.2, fill: 'var(--ae-pin)' }));
			pic.appendChild(svg('path', { d: 'M24 31a6.5 6.5 0 0 1 0-6 M34 25a6.5 6.5 0 0 1 0 6', fill: 'none', stroke: color, 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M21 33.5a10 10 0 0 1 0-11 M37 22.5a10 10 0 0 1 0 11', fill: 'none', stroke: color, 'stroke-opacity': .55, 'stroke-width': 1.2, 'stroke-linecap': 'round' }));

			[ 5, 9, 13, 17 ].forEach((bh, i) => {
				pic.appendChild(svg('rect', { x: 43 + i * 4.5, y: 45 - bh, width: 2.8, height: bh, rx: 1, fill: i < 3 ? color : 'var(--ae-pin)' }));
			});

			pic.appendChild(svg('path', { d: 'M34 58v-7h12v7z', fill: color, 'fill-opacity': .32, stroke: color, 'stroke-opacity': .8 }));
		}
		else {
			pic.appendChild(svg('path', { d: 'M29 45V30 M25 45h8', stroke: 'var(--ae-pin-off)', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('circle', { cx: 29, cy: 28, r: 2, fill: 'var(--ae-pin-off)' }));

			[ 5, 9, 13, 17 ].forEach((bh, i) => {
				pic.appendChild(svg('rect', { x: 43 + i * 4.5, y: 45 - bh, width: 2.8, height: bh, rx: 1, fill: 'var(--ae-pin-off)', 'fill-opacity': .45 }));
			});
		}
	}
	else if (kind == 'vpn') {
		pic.appendChild(svg('rect', { x: 15, y: 19, width: 50, height: 32, rx: 3, fill: 'var(--ae-jack)', stroke: line }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M40 22l12 4v9c0 7-5 11.5-12 14-7-2.5-12-7-12-14v-9z', fill: color, 'fill-opacity': .24, stroke: color, 'stroke-width': 1.4, 'stroke-linejoin': 'round' }));
			pic.appendChild(svg('rect', { x: 36, y: 34, width: 8, height: 7, rx: 1.4, fill: 'var(--ae-pin)' }));
			pic.appendChild(svg('path', { d: 'M37.5 34v-2.2a2.5 2.5 0 0 1 5 0V34', fill: 'none', stroke: 'var(--ae-pin)', 'stroke-width': 1.4 }));
			pic.appendChild(svg('path', { d: 'M34 58v-7h12v7z', fill: color, 'fill-opacity': .32, stroke: color, 'stroke-opacity': .8 }));
		}
		else {
			pic.appendChild(svg('path', { d: 'M40 22l12 4v9c0 7-5 11.5-12 14-7-2.5-12-7-12-14v-9z', fill: 'none', stroke: 'var(--ae-pin-off)', 'stroke-width': 1.3, 'stroke-linejoin': 'round' }));
			pic.appendChild(svg('rect', { x: 36.5, y: 34, width: 7, height: 6, rx: 1.2, fill: 'var(--ae-pin-off)' }));
		}
	}
	else if (kind == 'usb') {
		pic.appendChild(svg('rect', { x: 17, y: 24, width: 46, height: 22, rx: 3, fill: 'var(--ae-jack)', stroke: line }));
		pic.appendChild(svg('rect', { x: 22, y: 29, width: 36, height: 6, rx: 1.2, fill: 'var(--ae-node)', stroke: line }));

		for (let i = 0; i < 4; i++)
			pic.appendChild(svg('rect', { x: 26 + i * 7.5, y: 30.5, width: 4, height: 3, rx: .6, fill: pin }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M27 58V35h26v23z', fill: color, 'fill-opacity': .26, stroke: color, 'stroke-opacity': .8 }));
			pic.appendChild(svg('path', { d: 'M35 44h10 M37 49h6', stroke: color, 'stroke-opacity': .8, 'stroke-width': 1.3, 'stroke-linecap': 'round' }));
		}
	}
	else if (kind == 'vlan') {
		pic.appendChild(svg('rect', { x: 15, y: 20, width: 50, height: 30, rx: 2.5, fill: 'var(--ae-jack)', stroke: line }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('rect', { x: 19, y: 24, width: 42, height: 22, rx: 2, fill: color, 'fill-opacity': .16, stroke: color, 'stroke-opacity': .65, 'stroke-width': 1 }));
			pic.appendChild(svg('path', { d: 'M24 30h16 M24 35h24 M24 40h12', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('circle', { cx: 52, cy: 30, r: 2.2, fill: 'var(--ae-pin)' }));
			pic.appendChild(svg('circle', { cx: 52, cy: 40, r: 2.2, fill: color }));
			pic.appendChild(svg('path', { d: 'M33 58v-8h14v8z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
		}
		else {
			pic.appendChild(svg('path', { d: 'M24 30h16 M24 35h24 M24 40h12', stroke: 'var(--ae-pin-off)', 'stroke-width': 2, 'stroke-linecap': 'round' }));
		}
	}
	else if (kind == 'bridge') {
		pic.appendChild(svg('rect', { x: 15, y: 20, width: 50, height: 30, rx: 2.5, fill: 'var(--ae-jack)', stroke: line }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('rect', { x: 18, y: 23, width: 44, height: 24, rx: 2, fill: color, 'fill-opacity': .14, stroke: color, 'stroke-opacity': .55 }));
			pic.appendChild(svg('path', { d: 'M26 37h28 M40 28v14 M26 37v5 M54 37v5', stroke: color, 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('circle', { cx: 40, cy: 28, r: 2.6, fill: 'var(--ae-pin)' }));

			for (const nx of [ 26, 40, 54 ])
				pic.appendChild(svg('rect', { x: nx - 3, y: 41, width: 6, height: 4, rx: 1, fill: color }));

			pic.appendChild(svg('path', { d: 'M34 58v-8h12v8z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
		}
		else {
			pic.appendChild(svg('path', { d: 'M26 37h28 M40 28v14 M26 37v5 M54 37v5', stroke: 'var(--ae-pin-off)', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('circle', { cx: 40, cy: 28, r: 2.4, fill: 'var(--ae-pin-off)' }));
		}
	}
	else if (kind == 'wifi') {
		pic.appendChild(svg('rect', { x: 15, y: 20, width: 50, height: 30, rx: 3, fill: 'var(--ae-jack)', stroke: line }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 6, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('rect', { x: 17, y: 22, width: 46, height: 26, rx: 2, fill: color, 'fill-opacity': .12 }));
			pic.appendChild(svg('circle', { cx: 40, cy: 43, r: 2.6, fill: 'var(--ae-pin)' }));
			pic.appendChild(svg('path', { d: 'M34 38a8.5 8.5 0 0 1 12 0', fill: 'none', stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M29.5 33.5a15 15 0 0 1 21 0', fill: 'none', stroke: color, 'stroke-opacity': .8, 'stroke-width': 1.7, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M25 29a21.5 21.5 0 0 1 30 0', fill: 'none', stroke: color, 'stroke-opacity': .5, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M34 58v-8h12v8z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
		}
		else {
			pic.appendChild(svg('circle', { cx: 40, cy: 43, r: 2.4, fill: 'var(--ae-pin-off)' }));
			pic.appendChild(svg('path', { d: 'M34 38a8.5 8.5 0 0 1 12 0 M29.5 33.5a15 15 0 0 1 21 0', fill: 'none', stroke: 'var(--ae-pin-off)', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
		}
	}
	else if (kind == 'sfp') {
		pic.appendChild(svg('rect', { x: 15, y: 21, width: 50, height: 29, rx: 2.5, fill: 'var(--ae-jack)', stroke: line }));
		pic.appendChild(svg('path', { d: 'M15 30h3v11h-3 M65 30h-3v11h3', fill: 'none', stroke: line, 'stroke-width': 1 }));

		if (up) {
			pic.appendChild(svg('rect', { x: 18, y: 24, width: 44, height: 23, rx: 1.8, fill: color, 'fill-opacity': .12, stroke: color, 'stroke-opacity': .55, 'stroke-width': 1 }));

			if (isSc) {
				pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 3.6, 'stroke-opacity': .34, 'stroke-linecap': 'round' }));
				pic.appendChild(svg('path', { d: 'M35 58v-6h-5V29h20v23h-5v6z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
				pic.appendChild(svg('path', { d: 'M40 26.5v7.5', stroke: 'var(--ae-pin)', 'stroke-width': 2.8, 'stroke-linecap': 'round' }));
				pic.appendChild(svg('path', { d: 'M33 48h14 M37 54.5h6', stroke: color, 'stroke-opacity': .75, 'stroke-width': 1.2, 'stroke-linecap': 'round' }));
			}
			else {
				pic.appendChild(svg('path', { d: 'M33 58V96 M47 58V96', stroke: color, 'stroke-width': 3.2, 'stroke-opacity': .32, 'stroke-linecap': 'round' }));
				pic.appendChild(svg('path', { d: 'M27 58V31h12v14h2V31h12v27h-12v-7h-2v7z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
				pic.appendChild(svg('path', { d: 'M33 27v6 M47 27v6', stroke: 'var(--ae-pin)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }));
				pic.appendChild(svg('path', { d: 'M30 53h6 M44 53h6', stroke: color, 'stroke-opacity': .75, 'stroke-width': 1.2, 'stroke-linecap': 'round' }));
			}
		}
		else {
			pic.appendChild(svg('rect', { x: 23, y: 32, width: 34, height: 7, rx: 1.2, fill: 'none', stroke: line, 'stroke-width': 1 }));

			for (let i = 0; i < 6; i++)
				pic.appendChild(svg('path', { d: `M${27.5 + i * 5} 34v3`, stroke: 'var(--ae-pin-off)', 'stroke-width': 1.4 }));
		}
	}
	else {
		pic.appendChild(svg('path', { d: 'M18 50V24h9v-7h26v7h9v26z', fill: 'var(--ae-jack)', stroke: 'rgba(var(--ae-line-rgb), .3)' }));

		if (up) {
			pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 7, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
			pic.appendChild(svg('path', { d: 'M23 58V29h8v-7h18v7h8v29z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
		}

		for (let i = 0; i < 8; i++)
			pic.appendChild(svg('path', { d: `M${29.5 + i * 3} 25v7`, stroke: pin, 'stroke-width': 1.3 }));
	}

	const led = pic.appendChild(svg('rect', { x: 13, y: 9, width: 9, height: 5, rx: 1.5, fill: up ? UP : 'var(--ae-jack-off)' }));
	const led2On = up && (speed >= 480 || [ 'wwan', 'vpn', 'bridge', 'wifi' ].includes(kind));

	pic.appendChild(svg('rect', { x: 58, y: 9, width: 9, height: 5, rx: 1.5, fill: led2On ? AMBER : 'var(--ae-jack-off)' }));

	const down = pic.appendChild(svg('circle', { cx: kind == 'sfp' && !isSc ? 33 : 38, r: 2.4, fill: isUpstream ? UP : DOWN, opacity: 0 }));
	const back = pic.appendChild(svg('circle', { cx: kind == 'sfp' && !isSc ? 47 : 42, r: 2.4, fill: isUpstream ? DOWN : UP, opacity: 0 }));

	return { pic, led, down, back };
}

return baseclass.extend({
	__init__() {
		this.prev = null;
		this.cpuPrev = null;
		this.links = [];
		this.rates = {};
		this.hists = {};
		this.sel = 'net';
		this.survey = {};
		this.spots = {};
		this.phases = {};
		this.topoKey = null;
		this.upLinks = {};
		this.homes = {};
		this.motion = readMotion();
		this.tempHists = readTempHists();
		this.tempCharts = [];
		this.tempChartKey = null;
		this.tempCombined = null;
		this.tempOrder = [];
		this.tempChartsOn = lib.load('temp.charts', 'on') != 'off';
		this.tempChartMode = lib.load('temp.chart.mode', 'combined') == 'separate' ? 'separate' : 'combined';
		this.tempWin = readTempWindow();
		this.tempSavedAt = 0;
		this.lastTempDraw = 0;

		this.build();
		poll.add(() => this.sample(), 1);
		poll.add(() => this.tick(), SLOW);
		requestAnimationFrame((t) => this.animate(t));
	},

	build() {
		this.cpu = card('CPU');
		this.mem = card(_('Memory'));
		this.conn = card(_('Active Connections'));
		this.cli = card(_('Clients'));

		/* canvases are sized inline: they must never take their size from their own content */
		const readout = (color, arrow) => {
			const num = E('b', {}, [ '–' ]), unit = E('small', {}, [ '' ]);

			return {
				num, unit,
				node: E('span', { 'style': 'color:' + color }, [ E('i', {}, [ arrow ]), num, unit ])
			};
		};

		this.down = readout(DOWN, '↓');
		this.up = readout(UP, '↑');
		this.legend = E('div', { 'class': 'ae-readout' }, [ this.down.node, this.up.node ]);
		this.gauge = E('canvas', {
			'role': 'img', 'aria-label': _('WAN speed'),
			'style': 'position:absolute;inset:0;width:100%;height:100%'
		});
		this.mini = E('canvas', {
			'role': 'img', 'aria-label': _('Traffic of the selected item'),
			'style': 'position:absolute;inset:0;width:100%;height:100%'
		});
		this.info = E('div', { 'class': 'ae-info' });
		this.head = E('div', { 'class': 'ae-info-head' });
		this.miniBox = E('div', { 'class': 'ae-mini', 'style': 'position:relative;height:125px' }, [ this.mini ]);
		this.bands = E('div', { 'class': 'ae-bands' });
		this.wifi = E('canvas', {
			'role': 'img', 'aria-label': _('Wi-Fi devices by signal strength'),
			'style': 'position:absolute;inset:0;width:100%;height:100%',
			'click': (ev) => this.pickSpot(ev)
		});

		this.ports = [];
		this.portBox = E('div', { 'class': 'ae-ports' });
		this.ifaceItems = [];
		this.ifacePickOpen = false;
		this.ifaceBox = E('div', { 'class': 'ae-ports' });
		this.ifacePickBox = E('div', {
			'style': 'display:none;margin-top:8px;padding:8px;border-radius:10px;border:1px solid rgba(var(--ae-line-rgb),.22);background:var(--ae-node);max-height:220px;overflow-y:auto'
		});
		this.ifaceGraphLink = E('a', {
			'href': L.url('admin/status/realtime/bandwidth'),
			'hidden': true
		}, [ _('live graphs ›') ]);
		this.ifacePickBtn = E('button', {
			'type': 'button',
			'class': 'ae-motion',
			'click': () => {
				this.ifacePickOpen = !this.ifacePickOpen;
				this.ifacePickBtn.textContent = this.ifacePickOpen ? _('Done') : '+ ' + _('Add');
				this.ifacePickBox.style.display = this.ifacePickOpen ? '' : 'none';
				if (this.ifacePickOpen)
					this.renderIfacePicker();
				this.syncIfaceSize(true);
			}
		}, [ '+ ' + _('Add') ]);
		this.tempBox = E('div', { 'class': 'ae-temps' });
		this.tempChartBox = E('div', {
			'hidden': !this.tempChartsOn,
			'style': 'display:grid;margin-top:12px;align-items:stretch'
		});
		this.tempChartToggle = E('button', {
			'type': 'button',
			'class': 'ae-motion',
			'aria-pressed': this.tempChartsOn ? 'true' : 'false',
			'click': () => {
				this.tempChartsOn = !this.tempChartsOn;
				lib.store('temp.charts', this.tempChartsOn ? 'on' : 'off');
				this.tempChartToggle.textContent = this.tempChartsOn ? _('Hide graphs') : _('Show graphs');
				this.tempChartToggle.setAttribute('aria-pressed', this.tempChartsOn ? 'true' : 'false');
				this.tempChartBox.hidden = !this.tempChartsOn;
				this.tempChartBox.style.display = this.tempChartsOn ? 'grid' : 'none';
				this.showTempTools();
				if (this.tempChartsOn) {
					this.syncTempChartHeight();
					this.drawTempCharts(true);
				}
			}
		}, [ this.tempChartsOn ? _('Hide graphs') : _('Show graphs') ]);

		this.tempModeToggle = lib.choice(
			[ [ 'combined', _('Combined') ], [ 'separate', _('Separate') ] ],
			this.tempChartMode,
			(id) => {
				this.tempChartMode = id;
				lib.store('temp.chart.mode', id);
				this.tempChartKey = null;
				this.showTemps();
			}
		);
		this.tempModeToggle.setAttribute('aria-label', _('Graph layout'));

		this.tempWinMenuOpen = false;
		this.tempWinBtn = E('button', {
			'type': 'button',
			'class': 'ae-motion',
			'aria-haspopup': 'listbox',
			'aria-expanded': 'false',
			'click': (ev) => {
				ev.stopPropagation();
				this.setTempWinMenu(!this.tempWinMenuOpen);
			}
		}, [ _('Time') + ': ' + tempWindowLabel(this.tempWin) + ' ▾' ]);
		this.tempWinMenu = E('div', {
			'role': 'listbox',
			'style': [
				'display:none;position:absolute;top:calc(100% + 4px);right:0;z-index:80;',
				'min-width:92px;padding:4px;border-radius:10px;',
				'background:var(--ae-pop);border:1px solid var(--ae-line-strong);',
				'box-shadow:0 10px 28px rgba(var(--ae-shadow-rgb),calc(.55 * var(--ae-shade)));',
				'flex-direction:column;gap:2px'
			].join('')
		}, TEMP_WINDOWS.map(([ sec, label ]) => E('button', {
			'type': 'button',
			'role': 'option',
			'data-sec': String(sec),
			'click': (ev) => {
				ev.stopPropagation();
				this.tempWin = sec;
				lib.store('temp.window', String(sec));
				this.tempWinBtn.textContent = _('Time') + ': ' + label + ' ▾';
				this.setTempWinMenu(false);
				this.updateTempWinMenu();
				this.drawTempCharts(true);
			}
		}, [ label ])));
		this.tempWinWrap = E('span', {
			'style': 'position:relative;display:inline-flex;align-items:center'
		}, [ this.tempWinBtn, this.tempWinMenu ]);
		this.updateTempWinMenu();
		if (!this.tempChartsOn)
			this.tempChartBox.style.display = 'none';
		this.showTempTools();

		document.addEventListener('click', (ev) => {
			if (this.tempWinMenuOpen && !this.tempWinWrap.contains(ev.target))
				this.setTempWinMenu(false);
		});
		document.addEventListener('keydown', (ev) => {
			if (ev.key == 'Escape' && this.tempWinMenuOpen)
				this.setTempWinMenu(false);
		});
		window.addEventListener('pagehide', () => writeTempHists(this.tempHists));
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState == 'hidden')
				writeTempHists(this.tempHists);
		});
		this.vpnBox = E('div', { 'class': 'ae-vpn' });

		this.topo = E('div', { 'class': 'ae-topo' });

		const motion = E('button', {
			'type': 'button',
			'class': 'ae-motion',
			'click': (ev) => {
				this.motion = !this.motion;
				writeMotion(this.motion);
				ev.currentTarget.textContent = this.motion ? _('Pause') : _('Play');
			}
		}, [ this.motion ? _('Pause') : _('Play') ]);

		const tile = (...nodes) => E('div', { 'class': 'ae-card' }, nodes);

		this.tiles = tiles;

		const root = E('div', { 'class': 'ae-dash' }, [ tiles.create([
			{ id: 'cpu', name: 'CPU', size: 6, node: this.cpu.node },
			{ id: 'memory', name: _('Memory'), size: 6, node: this.mem.node },
			{ id: 'connections', name: _('Active Connections'), size: 6, node: this.conn.node },
			{ id: 'clients', name: _('Clients'), size: 6, node: this.cli.node },
			{ id: 'ports', name: _('Ports'), size: 15, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ _('Ports') ]),
					E('a', { 'href': L.url('admin/status/realtime/bandwidth') }, [ _('live graphs ›') ])
				]),
				this.portBox
			) },
			{ id: 'wifi', name: _('Wi-Fi signal'), size: 9, node: tile(
				E('div', { 'class': 'ae-label' }, [ E('span', {}, [ _('Wi-Fi signal') ]), E('span', { 'class': 'ae-tag' }, [ _('closer = stronger') ]) ]),
				E('div', { 'class': 'ae-gauge', 'style': 'position:relative;min-height:190px' }, [ this.wifi ]),
				this.bands
			) },
			{ id: 'map', name: _('Network map'), size: 17, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ _('Network map') ]),
					E('span', { 'class': 'ae-tag' }, [ _('click anything to inspect it') ]),
					motion
				]),
				this.topo
			) },
			{ id: 'internet', name: _('Internet'), size: 7, node: tile(
				E('div', { 'class': 'ae-follow' }, [
					this.head,
					E('div', { 'class': 'ae-speed', 'style': 'position:relative;height:218px' }, [ this.gauge, this.legend ]),
					this.info,
					this.miniBox
				])
			) },
			{ id: 'temps', name: _('Temperatures'), size: 12, node: tile(
				E('div', { 'class': 'ae-label', 'style': 'gap:4px 8px;align-items:center' }, [
					E('span', {}, [ _('Temperatures') ]),
					E('a', { 'href': L.url('admin/status/realtime/temperature') }, [ _('history ›') ]),
					E('span', { 'style': 'display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;margin-left:auto' }, [
						lib.unitSwitch(() => { this.showTemps(); this.drawTempCharts(true); }),
						this.tempChartToggle,
						this.tempModeToggle,
						this.tempWinWrap
					])
				]),
				this.tempBox,
				this.tempChartBox
			) },
			{ id: 'vpn', name: 'VPN', size: 12, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ 'VPN' ]),
					E('a', { 'href': L.url('admin/network/network') }, [ _('interfaces ›') ])
				]),
				this.vpnBox
			) },
			{ id: 'ifaces', name: _('Interfaces'), size: 5, fit: true, hidden: true, node: tile(
				E('div', { 'class': 'ae-label', 'style': 'gap:4px 8px;align-items:center' }, [
					E('span', {}, [ _('Interfaces') ]),
					this.ifaceGraphLink,
					this.ifacePickBtn
				]),
				this.ifaceBox,
				this.ifacePickBox
			) }
		], () => {
			this.drawTopo();
			this.paint();
		}) ]);

		tiles.setEmpty('temps', true);
		tiles.setEmpty('vpn', true);

		const view = document.querySelector('#view');
		view.parentNode.insertBefore(root, view);

		/* tag the stock sections so the stylesheet can pair them up */
		const names = { [_('System')]: 'system', [_('Memory')]: 'memory', [_('Storage')]: 'storage', [_('Port status')]: 'ports', [_('Temperature')]: 'temps', [_('Wireless')]: 'wifi', [_('Network')]: 'network', [_('DHCP Leases')]: 'dhcp' };
		const tag = () => {
			const found = view.querySelectorAll(':scope > .cbi-section');

			found.forEach((s) => {
				const name = names[s.querySelector('h3')?.firstChild?.data];

				if (name)
					s.setAttribute('data-ae', name);
			});

			return found.length > 0;
		};

		if (!tag()) {
			const obs = new MutationObserver(() => { if (tag()) obs.disconnect(); });
			obs.observe(view, { childList: true });
		}

		/* canvases hold pixels, so they are redrawn when light and dark swap */
		document.addEventListener('aether-mode', () => {
			this.paint();
			this.showTemps();
			this.drawTempCharts(true);
		});

		new ResizeObserver(() => {
			this.paint();
			this.topoKey = null;
			this.drawTopo();
			this.syncTempChartHeight();
			this.drawTempCharts(true);
			if (this.model)
				this.syncIfaceSize();
		}).observe(root);
	},

	/* traffic counters only, once a second */
	async sample() {
		const aps = this.model?.aps || [];
		const [ devs, ...lists ] = await Promise.all([
			L.resolveDefault(callDevices(), null),
			...aps.map((ap) => L.resolveDefault(callAssoc(ap.dev), []))
		]);
		const now = performance.now() / 1000;

		if (!devs)
			return;

		const dt = this.prev ? now - this.prev.t : 0;

		if (dt > .2) {
			this.rates = {};

			for (const d in devs) {
				const a = this.prev.devs[d]?.stats, b = devs[d].stats;

				if (a && b)
					this.rates[d] = {
						rx: Math.max(0, b.rx_bytes - a.rx_bytes) * 8 / dt,
						tx: Math.max(0, b.tx_bytes - a.tx_bytes) * 8 / dt
					};
			}

		}

		const stations = {};

		aps.forEach((ap, i) => {
			ap.stations = lists[i];
			lists[i].forEach((st) => { stations[st.mac.toLowerCase()] = st; });
		});

		const before = this.prev;

		if (!before || dt > .2)
			this.prev = { t: now, devs, stations };

		if (this.model) {
			this.model.devs = devs;

			if (dt > .2)
				this.measure(now, dt, before.stations || {}, stations);

			const shown = this.ports.find((p) => p.node.matches(':hover, :focus-visible'));

			if (shown)
				this.portTip(shown.device);

			const shownIf = (this.ifaceItems || []).find((p) => p.node.matches(':hover, :focus-visible'));

			if (shownIf)
				this.ifaceTip(shownIf.key);

			this.drawTopo();

			if (this.vpnList?.length)
				this.showVpn();
		}

		if (!this.motion)
			this.paint();
	},

	paint() {
		const t = this.clock();

		this.drawGauge(t);
		this.drawWifi(t);

		if (!this.miniBox.hidden)
			lib.stream(this.mini, this.pair(this.sel), t, { scale: lib.bits(Math.pow(10, this.ceiling())), motion: this.motion });

		/* numbers ten times a second: smooth, still readable */
		if (!this.motion || Math.abs(t - (this.lastRead || 0)) > .1) {
			const hist = this.hists[this.sel] || [];

			this.lastRead = t;
			this.showReadout(this.down, 'rx', t, hist);
			this.showReadout(this.up, 'tx', t, hist);
			this.portRates(t);
		}

		this.drawTempCharts();
	},

	async tick() {
		const safe = (p, d) => L.resolveDefault(p, d);
		const [ devs, wifi, ifaces, info, leases, hints, table, builtin, sensors, stat, count, max, temp, , wg, mwan3, jacks ] = await Promise.all([
			safe(callDevices(), {}), safe(callWireless(), {}), safe(callIfaces(), []),
			safe(callInfo(), {}), safe(callLeases(), {}),
			safe(callHints(), {}), safe(callHosts(), {}),
			safe(this.builtin || callPorts(), []), safe(callSensors(), []),
			safe(fs.read('/proc/stat'), ''),
			safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_count'), ''),
			safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_max'), ''),
			safe(fs.trimmed('/sys/devices/virtual/thermal/thermal_zone0/temp'), ''),
			safe(uci.load('dhcp'), null),
			safe(callWg(), {}),
			safe(callMwan3(), {}),
			safe(this.readSwitch(), {})
		]);
		const aps = [];

		for (const r in wifi)
			for (const i of (wifi[r].interfaces || []))
				if (i.ifname && devs[i.ifname]) {
					const iw = i.iwinfo || {}, rw = wifi[r].iwinfo || {};

					aps.push({
						radio: r, mhz: iw.frequency, channel: rw.channel, htmode: wifi[r].config?.htmode, dev: i.ifname, band: wifi[r].config?.band, ssid: i.config?.ssid || i.ifname,
						bssid: iw.bssid, mode: iw.mode, security: security(iw.encryption), txpower: rw.txpower, noise: rw.noise ?? iw.noise,
						hardware: rw.hardware?.name, modes: rw.hwmodes_text, country: rw.country
					});
				}

		await Promise.all(aps.map((ap) => safe(callAssoc(ap.dev), []).then((l) => { ap.stations = l; })));
		await Promise.all(aps.map((ap) => safe(callSurvey(ap.dev), []).then((l) => this.measureAir(ap, l))));

		const wan = this.findWan(ifaces, devs, mwan3);

		this.showCpu(stat, info, temp);

		const m = info.memory || {};

		if (m.total) {
			const used = m.total - (m.available ?? (m.free + m.buffered));
			const pct = used / m.total * 100;

			this.mem.set('%1024.0mB'.format(used), _('of %1024.0mB, cache excluded').format(m.total), pct.toFixed(0) + '%', pct);
		}

		if (+max > 0)
			this.conn.set((+count).toLocaleString(), _('limit %s').format((+max).toLocaleString()), (count / max * 100).toFixed(1) + '%', count / max * 100);

		const wl = aps.reduce((n, ap) => n + ap.stations.length, 0);
		const ls = (leases.dhcp_leases || []).length;

		this.cli.set(String(wl), N_(ls, 'on Wi-Fi • %d DHCP lease', 'on Wi-Fi • %d DHCP leases').format(ls), aps.length ? '%d SSID'.format(aps.length) : '', ls ? wl / Math.max(ls, wl) * 100 : 0);

		const known = {};

		for (const mac in hints)
			known[mac.toLowerCase()] = { name: hints[mac].name, ip: hints[mac].ipaddrs?.[0] };

		for (const l of (leases.dhcp_leases || []))
			known[(l.macaddr || '').toLowerCase()] = { name: l.hostname, ip: l.ipaddr, expires: l.expires, lease: true };

		/* reserved (static) addresses, from /etc/config/dhcp host sections */
		for (const h of uci.sections('dhcp', 'host'))
			for (const mac of L.toArray(h.mac).join(' ').split(/\s+/).filter(Boolean)) {
				const k = known[mac.toLowerCase()] ||= {};

				k.reserved = h.ip || true;
				k.name ||= h.name;
				k.ip ||= h.ip;
			}

		const v6 = {};

		for (const l of (leases.dhcp6_leases || []))
			if (l.hostname)
				(v6[l.hostname.toLowerCase()] ||= []).push(...(l.ip6addrs || [ l.ip6addr ]).filter(Boolean).map((a) => a.replace(/\/128$/, '')));

		for (const mac in known) {
			const n = (known[mac].name || '').toLowerCase();

			if (n && v6[n])
				known[mac].ip6 = v6[n];
		}

		this.model = { wan, devs, aps, known, table, ifaces, mwan3, leases: leases.dhcp_leases || [], leases6: leases.dhcp6_leases || [] };
		this.builtin = builtin;
		this.jacks = jacks;
		this.model.table = this.settle(table);
		const sfpDevs = builtin.filter((p) => devs[p.device]);
		const sfpLinkKey = JSON.stringify(sfpDevs.map((p) => {
			const l = jacks[p.device] || devs[p.device].link || {};
			return [ p.device, !!l.carrier, devs[p.device].link?.changes ?? null ];
		}));

		if (sfpDevs.length && sfpLinkKey != this.sfpLinkKey) {
			this.sfpLinkKey = sfpLinkKey;
			this.sfp = await safe(callSfp(), {});
		}
		this.sensors = sensors.map((s) => Object.assign(s, { name: lib.sensorName(s, wifi) }));
		this.recordTemps(this.sensors);
		this.showBands();
		this.showPorts();
		this.showIfaces();
		this.showTemps();
		this.wg = wg;
		this.showVpn();
		this.drawTopo();
	},

	findWan(ifaces, devs, mwan3, target) {
		return lib.findWan(ifaces, devs, mwan3, target);
	},

	wanDev(wan, devs) {
		return lib.wanDev(wan ?? this.model?.wan, devs ?? this.model?.devs);
	},

	showCpu(stat, info, temp) {
		const lines = stat.split('\n').filter((l) => /^cpu/.test(l));
		const f = (lines[0] || '').trim().split(/\s+/).slice(1, 9).map(Number);
		const cores = Math.max(1, lines.length - 1);
		const load = Array.isArray(info.load) ? (info.load[0] / 65535).toFixed(2) : '?';
		const parts = [ _('load %s').format(load), N_(cores, '%d core', '%d cores').format(cores) ];

		if (+temp > 0) {
			const c = temp > 1000 ? temp / 1000 : +temp;
			parts.push(lib.temp(c));
		}

		let pct = null;

		if (f.length == 8) {
			const total = f.reduce((a, b) => a + b, 0), idle = f[3] + f[4];

			if (this.cpuPrev && total > this.cpuPrev.total)
				pct = 100 * (1 - (idle - this.cpuPrev.idle) / (total - this.cpuPrev.total));

			this.cpuPrev = { total, idle };
		}

		this.cpu.set(pct == null ? '–' : pct.toFixed(0) + '%', parts.join(' • '), '', pct);
	},

	clock() {
		return performance.now() / 1000 - (this.motion ? LAG : 0);
	},

	/* top of the scale: the WAN port's link speed, so it never rescales */
	ceiling() {
		const speed = this.model?.devs[this.wanDev()]?.link?.speed;
		return Math.log10((speed > 0 ? speed : 1000) * 1e6);
	},

	level(bits, top) {
		return Math.max(0, Math.min(1, (Math.log10(bits + 1) - FLOOR) / (top - FLOOR)));
	},

	/* value at time t, eased between samples */
	at(key, t, map, h) {
		return lib.at(key, t, map, h);
	},

	/* the selected item's speed; a dash when the router cannot count it */
	showReadout(out, key, t, hist) {
		const [ n, u ] = hist.length ? rate(this.at(key, t, (v) => v, hist)).split(' ') : [ '–', '' ];

		out.num.textContent = n;
		out.unit.textContent = u;
	},

	pair(id) {
		const hist = this.hists[id] || [];

		return [ { key: 'rx', rgb: lib.DOWN, label: '↓', hist }, { key: 'tx', rgb: lib.UP, label: '↑', hist } ];
	},

	/* size a canvas to its box; returns null when there is nothing to draw on */
	surface(c) {
		return lib.surface(c);
	},

	/* speedometer on the same fixed scale: download outside, upload inside */
	drawGauge(t) {
		const s = this.surface(this.gauge);

		if (!s)
			return;

		const { g, w, h } = s, top = this.ceiling(), hist = this.hists[this.sel] || [];
		const R = Math.min(w / 2 - 46, (h - 42) / 1.6), cx = w / 2, cy = R + 24;
		const A0 = Math.PI * .8, SPAN = Math.PI * 1.4;
		const arc = (r, f, width, style) => {
			g.beginPath();
			g.arc(cx, cy, r, A0, A0 + SPAN * f);
			g.lineWidth = width;
			g.strokeStyle = style;
			g.stroke();
		};

		const rail = `rgba(${lib.rgb('line')},.1)`, muted = `rgb(${lib.rgb('muted')})`;

		g.lineCap = 'round';
		arc(R, 1, 13, rail);
		arc(R - 20, 1, 8, rail);

		g.textAlign = 'center';
		g.textBaseline = 'middle';

		for (let e = FLOOR; e <= top; e++) {
			const a = A0 + SPAN * (e - FLOOR) / (top - FLOOR);

			g.fillStyle = muted;
			g.fillText([ '10k', '100k', '1M', '10M', '100M', '1G', '10G' ][e - 4] || '', cx + Math.cos(a) * (R + 26), cy + Math.sin(a) * (R + 17));
		}

		for (const [ key, rgb, r, lw ] of [ [ 'rx', lib.rgb('cyan'), R, 13 ], [ 'tx', lib.rgb('green'), R - 20, 8 ] ]) {
			const f = this.at(key, t, (v) => this.level(v, top), hist);

			if (f <= 0)
				continue;

			arc(r, f, lw + 9, `rgba(${rgb},.13)`);
			arc(r, f, lw, `rgb(${rgb})`);

			const a = A0 + SPAN * f, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
			const glow = g.createRadialGradient(x, y, 0, x, y, 22);

			glow.addColorStop(0, `rgba(${rgb},.8)`);
			glow.addColorStop(1, `rgba(${rgb},0)`);
			g.fillStyle = glow;
			g.beginPath(); g.arc(x, y, 22, 0, 7); g.fill();
			g.fillStyle = '#fff';
			g.beginPath(); g.arc(x, y, lw / 2 - 1.5, 0, 7); g.fill();
		}

		this.legend.style.top = cy + 'px';
	},

	/* Wi-Fi devices around the router: distance is signal strength, color is
	 * the band (zones already show strong/fair/weak), ripples
	 * are the network's traffic. One slice per network. */
	drawWifi(t) {
		const s = this.surface(this.wifi), aps = this.model?.aps;

		if (!s || !aps)
			return;

		const { g, w, h } = s, cx = w / 2, cy = h - 14, R = Math.min(w / 2 - 6, h - 22), top = this.ceiling();
		const dist = (dbm) => R * (.14 + .86 * Math.max(0, Math.min(1, (-30 - dbm) / 55)));
		const dt = Math.max(0, Math.min(.1, t - (this.wifiAt || t)));
		const lvl = (hist) => Math.max(this.at('rx', t, (v) => this.level(v, top), hist), this.at('tx', t, (v) => this.level(v, top), hist));

		const text = `rgb(${lib.rgb('text')})`, muted = `rgb(${lib.rgb('muted')})`;

		this.wifiAt = t;
		this.hits = [];
		g.textAlign = 'center';

		/* strong, fair and weak zones */
		let inner = 0;

		for (const [ dbm, rgb ] of [ [ -60, lib.rgb('green') ], [ -70, lib.rgb('amber') ], [ -85, lib.rgb('rose') ] ]) {
			const o = dist(dbm);

			g.beginPath();
			g.arc(cx, cy, o, Math.PI, 0);
			g.arc(cx, cy, inner, 0, Math.PI, true);
			g.closePath();
			g.fillStyle = `rgba(${rgb},.05)`;
			g.fill();
			g.beginPath();
			g.arc(cx, cy, o, Math.PI, 0);
			g.lineWidth = 1;
			g.strokeStyle = `rgba(${rgb},.28)`;
			g.stroke();
			g.fillStyle = muted;
			g.fillText(String(dbm), cx + o - 4, cy + 12);
			inner = o;
		}

		if (!aps.length) {
			g.fillText(_('No Wi-Fi networks are up'), cx, cy - R / 2);
			return;
		}

		const slice = Math.PI / aps.length, seen = {}, labels = [];

		aps.forEach((ap, i) => {
			const a0 = Math.PI + slice * i, rgb = lib.rgb(BAND_RGB[ap.band] || 'cyan');
			const busy = lvl(this.hists['dev:' + ap.dev] || []);
			const phase = this.phases[ap.dev] = (this.phases[ap.dev] || 0) + dt * (.1 + busy * .8);

			for (let n = 0; n < 4; n++) {
				const f = (phase + n / 4) % 1;

				g.beginPath();
				g.arc(cx, cy, R * f, a0 + .02, a0 + slice - .02);
				g.lineWidth = 1.5 + busy * 3;
				g.strokeStyle = `rgba(${rgb},${((1 - f) * (.1 + busy * .55)).toFixed(3)})`;
				g.stroke();
			}

			if (i) {
				g.beginPath();
				g.moveTo(cx, cy);
				g.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
				g.lineWidth = 1;
				g.strokeStyle = `rgba(${lib.rgb('line')},.25)`;
				g.stroke();
			}

			const list = (ap.stations || []).slice().sort((a, b) => a.mac < b.mac ? -1 : 1);

			list.forEach((st, k) => {
				const mac = st.mac.toLowerCase(), known = this.model.known[mac] || {};
				const ang = a0 + slice * (k + 1) / (list.length + 1), far = dist(st.signal);
				const spot = this.spots[mac] ||= { d: far, a: ang };
				const ease = this.motion ? Math.min(1, dt * 3) : 1;

				/* glide when the signal or the line-up changes */
				spot.d += (far - spot.d) * ease;
				spot.a += (ang - spot.a) * ease;
				seen[mac] = true;

				const x = cx + Math.cos(spot.a) * spot.d, y = cy + Math.sin(spot.a) * spot.d;
				const tone = rgb, rad = 4 + lvl(this.hists[mac] || []) * 5;
				const glow = g.createRadialGradient(x, y, 0, x, y, rad * 3);

				glow.addColorStop(0, `rgba(${tone},.67)`);
				glow.addColorStop(1, `rgba(${tone},0)`);
				g.fillStyle = glow;
				g.beginPath(); g.arc(x, y, rad * 3, 0, 7); g.fill();
				g.fillStyle = `rgb(${tone})`;
				g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();

				if (mac == this.sel) {
					g.lineWidth = 2;
					g.strokeStyle = text;
					g.beginPath(); g.arc(x, y, rad + 3, 0, 7); g.stroke();
				}

				if (list.length <= 6 || mac == this.sel) {
					const name = clip(hostName(known.name) || known.ip || mac, 14);

					labels.push({ name, spot, x, y, rad, half: g.measureText(name).width / 2 });
				}

				this.hits.push({ id: mac, x, y });
			});
		});

		this.placeLabels(g, labels, w, cy, text);

		for (const mac in this.spots)
			if (!seen[mac])
				delete this.spots[mac];

		g.fillStyle = `rgb(${lib.rgb('green')})`;
		g.beginPath(); g.arc(cx, cy, 5, Math.PI, 0); g.fill();
	},

	/* names beside their dots, clear of each other. A name keeps its side for
	 * as long as it fits there, so it does not hop about while dots glide */
	placeLabels(g, labels, w, floor, color) {
		const boxes = labels.map((l) => ({ of: l, x0: l.x - l.rad, x1: l.x + l.rad, y0: l.y - l.rad, y1: l.y + l.rad }));
		const sides = [ [ 0, -1 ], [ 1, 0 ], [ -1, 0 ], [ 0, 1 ], [ 1, -1 ], [ -1, -1 ], [ 0, -2 ], [ 1, 1 ], [ -1, 1 ] ];

		g.fillStyle = color;

		for (const l of labels) {
			const at = (n) => {
				const [ sx, sy ] = sides[n], gap = l.rad + 4;
				const x = Math.max(l.half + 2, Math.min(w - l.half - 2, l.x + sx * (l.half + (sy ? 2 : gap))));
				const y = Math.max(6, l.y + (sy ? Math.sign(sy) * (gap + 5) + (Math.abs(sy) - 1) * Math.sign(sy) * 11 : 0));
				const b = { n, x, y, x0: x - l.half - 1, x1: x + l.half + 1, y0: y - 5, y1: y + 5 };

				/* how much of it would be covered, or fall below the base line */
				b.cost = boxes.reduce((sum, o) => o.of == l && !o.name ? sum
					: sum + Math.max(0, Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0)) * Math.max(0, Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0)), 0)
					+ Math.max(0, b.y1 - floor) * 100;

				return b;
			};
			let best = at(l.spot.side || 0);

			for (let n = 0; n < sides.length && best.cost > 0; n++) {
				const b = at(n);

				if (b.cost < best.cost)
					best = b;
			}

			l.spot.side = best.n;
			boxes.push(Object.assign(best, { name: true }));
			g.textBaseline = 'middle';
			g.fillText(l.name, best.x, best.y);
		}

		g.textBaseline = 'alphabetic';
	},

	pickSpot(ev) {
		const near = (this.hits || [])
			.map((p) => ({ id: p.id, d: Math.hypot(p.x - ev.offsetX, p.y - ev.offsetY) }))
			.sort((a, b) => a.d - b.d)[0];

		if (near && near.d < 26) {
			this.sel = near.id;
			this.drawTopo();
			this.paint();
		}
	},

	/* Older routers with a swconfig switch show their jacks as VLANs (eth0.1),
	 * which copy the carrier of the CPU port and so always look connected. The
	 * switch knows the real link; board.json says which jacks a VLAN covers. */
	async readSwitch() {
		if (!this.switches) {
			const board = JSON.parse(await L.resolveDefault(fs.read('/etc/board.json'), '') || '{}');

			this.switches = Object.entries(board.switch || {}).map(([ name, sw ]) => {
				const cpu = (sw.ports || []).filter((p) => p.device).map((p) => p.num);

				return { name, roles: (sw.roles || []).filter((r) => r.device).map((r) => ({
					device: r.device,
					ports: String(r.ports || '').split(/\s+/).filter((p) => /^\d+$/.test(p)).map(Number).filter((p) => !cpu.includes(p))
				})) };
			});
		}

		const out = {};

		await Promise.all(this.switches.map(async (sw) => {
			const state = await L.resolveDefault(callSwitch(sw.name), []);

			for (const r of sw.roles) {
				const ports = state.filter((p) => r.ports.includes(p.port)), on = ports.filter((p) => p.link);

				if (ports.length)
					out[r.device] = { carrier: on.length > 0, speed: Math.max(0, ...on.map((p) => p.speed || 0)), duplex: on.length && !on.some((p) => p.duplex) ? 'half' : 'full' };
			}
		}));

		return out;
	},

	/* link state of a jack: from the switch if there is one, else the device */
	jackLink(device) {
		return this.jacks?.[device] || this.model.devs[device]?.link || {};
	},

	/* the same for the network map, which rides out a short drop */
	mapLink(device) {
		const link = this.jackLink(device);

		return link.carrier ? link : this.upLinks[device]?.link || link;
	},

	/* A bonded or teamed machine has one MAC that can be learned on several
	 * ports in turn, and a link that blips takes its devices with it. Keep each
	 * wired device where it was until it has been gone from there for a while,
	 * so the map only redraws when something really moved. */
	settle(table) {
		const { devs, aps } = this.model, now = performance.now() / 1000;
		const onAir = new Set(aps.flatMap((ap) => (ap.stations || []).map((st) => st.mac.toLowerCase())));
		const cable = (dev) => !!devs[dev] && !devs[dev].wireless;
		const homes = {}, out = {};

		for (const dev in devs) {
			const link = this.jackLink(dev);

			if (link.carrier)
				this.upLinks[dev] = { link, at: now };
			else if (now - this.upLinks[dev]?.at > LINK_HOLD)
				delete this.upLinks[dev];
		}

		for (const mac of new Set([ ...Object.keys(this.homes), ...Object.keys(table) ])) {
			const cur = table[mac], old = this.homes[mac];
			let ports = Object.fromEntries(Object.entries(old?.ports || {}).filter(([ , at ]) => now - at <= HOST_HOLD));

			if (cur)
				ports[cur.dev] = now;

			/* joining Wi-Fi, or a port that is really down, moves it at once */
			const stay = old && ports[old.dev] != null && cable(old.dev) && this.mapLink(old.dev).carrier &&
				!onAir.has(mac) && (!cur || cable(cur.dev));

			if (!stay && !cur)
				continue;

			if (!stay)
				ports = { [cur.dev]: now };

			const dev = stay ? old.dev : cur.dev, ip = cur?.ip || old?.ip;

			homes[mac] = { dev, ip, ports };
			out[mac] = Object.assign({}, cur, { dev, ip, also: Object.keys(ports).filter((p) => p != dev).sort(L.naturalCompare) });
		}

		this.homes = homes;

		return out;
	},

	/* the router's own jacks, WAN first */
	showPorts() {
		const { devs, wan } = this.model, wanName = this.wanDev(wan, devs);
		const list = this.builtin.filter((p) => devs[p.device])
			.sort((a, b) => (b.role == 'wan') - (a.role == 'wan') || L.naturalCompare(a.device, b.device));
		const key = JSON.stringify([ wanName, list.map((p) => [ p.device, this.jackLink(p.device).carrier, this.jackLink(p.device).speed, this.sfp?.[p.device]?.connector ?? null, !!this.sfp?.[p.device]?.copper ]) ]);

		if (key == this.portKey)
			return;

		this.portKey = key;
		this.ports = list.map((p) => {
			const link = this.jackLink(p.device), up = !!link.carrier, speed = link.speed || 0;
			const color = !up ? 'var(--ae-jack-off)' : speed >= 2500 ? DOWN : speed >= 1000 ? UP : AMBER;
			const isWan = p.device == wanName || p.device == wan?.l3_device;
			const dev = devs[p.device], mod = this.sfp?.[p.device];
			const isCopper = mod ? (!!mod.copper || mod.connector == 0x21 || mod.connector == 0x22) : /^(tp|da)$/i.test(dev.link?.port || '');
			const isSfp = !isCopper && (!!mod || /^sfp/i.test(p.device) || /fibre|fiber|sfp/i.test(dev.link?.port || '') ||
				(dev.link?.supported || dev['link-supported'] || []).some((m) => /fibre|base[xs]r|baselr|basex|sfp/i.test(m)));
			const isSc = isSfp && mod?.connector == 1;
			const pic = svg('svg', { viewBox: '0 0 80 98', 'aria-hidden': 'true' });

			pic.appendChild(svg('rect', { x: 8, y: 4, width: 64, height: 54, rx: 7, fill: 'var(--ae-node)', stroke: color, 'stroke-width': 1.6, 'stroke-opacity': up ? .8 : 1 }));

			if (isSfp) {
				/* optical SFP cage: simplex SC when EEPROM reports 0x01, else duplex LC */
				pic.appendChild(svg('rect', { x: 15, y: 21, width: 50, height: 29, rx: 2.5, fill: 'var(--ae-jack)', stroke: 'rgba(var(--ae-line-rgb), .35)' }));
				pic.appendChild(svg('path', { d: 'M15 30h3v11h-3 M65 30h-3v11h3', fill: 'none', stroke: 'rgba(var(--ae-line-rgb), .35)', 'stroke-width': 1 }));

				if (up) {
					pic.appendChild(svg('rect', { x: 18, y: 24, width: 44, height: 23, rx: 1.8, fill: color, 'fill-opacity': .12, stroke: color, 'stroke-opacity': .55, 'stroke-width': 1 }));

					if (isSc) {
						pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 3.6, 'stroke-opacity': .34, 'stroke-linecap': 'round' }));
						pic.appendChild(svg('path', { d: 'M35 58v-6h-5V29h20v23h-5v6z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
						pic.appendChild(svg('path', { d: 'M40 26.5v7.5', stroke: 'var(--ae-pin)', 'stroke-width': 2.8, 'stroke-linecap': 'round' }));
						pic.appendChild(svg('path', { d: 'M33 48h14 M37 54.5h6', stroke: color, 'stroke-opacity': .75, 'stroke-width': 1.2, 'stroke-linecap': 'round' }));
					}
					else {
						pic.appendChild(svg('path', { d: 'M33 58V96 M47 58V96', stroke: color, 'stroke-width': 3.2, 'stroke-opacity': .32, 'stroke-linecap': 'round' }));
						pic.appendChild(svg('path', { d: 'M27 58V31h12v14h2V31h12v27h-12v-7h-2v7z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
						pic.appendChild(svg('path', { d: 'M33 27v6 M47 27v6', stroke: 'var(--ae-pin)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }));
						pic.appendChild(svg('path', { d: 'M30 53h6 M44 53h6', stroke: color, 'stroke-opacity': .75, 'stroke-width': 1.2, 'stroke-linecap': 'round' }));
					}
				}
				else {
					pic.appendChild(svg('rect', { x: 23, y: 32, width: 34, height: 7, rx: 1.2, fill: 'none', stroke: 'rgba(var(--ae-line-rgb), .35)', 'stroke-width': 1 }));

					for (let i = 0; i < 6; i++)
						pic.appendChild(svg('path', { d: `M${27.5 + i * 5} 34v3`, stroke: 'var(--ae-pin-off)', 'stroke-width': 1.4 }));
				}
			}
			else {
				pic.appendChild(svg('path', { d: 'M18 50V24h9v-7h26v7h9v26z', fill: 'var(--ae-jack)', stroke: 'rgba(var(--ae-line-rgb), .3)' }));

				if (up) {
					pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 7, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
					pic.appendChild(svg('path', { d: 'M23 58V29h8v-7h18v7h8v29z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
				}

				for (let i = 0; i < 8; i++)
					pic.appendChild(svg('path', { d: `M${29.5 + i * 3} 25v7`, stroke: up ? 'var(--ae-pin)' : 'var(--ae-pin-off)', 'stroke-width': 1.3 }));
			}

			/* the usual jack lights: green is link and blinks with traffic,
			 * orange is speed, lit from gigabit up */
			const led = pic.appendChild(svg('rect', { x: 13, y: 9, width: 9, height: 5, rx: 1.5, fill: up ? UP : 'var(--ae-jack-off)' }));

			pic.appendChild(svg('rect', { x: 58, y: 9, width: 9, height: 5, rx: 1.5, fill: up && speed >= 1000 ? AMBER : 'var(--ae-jack-off)' }));

			const down = pic.appendChild(svg('circle', { cx: isSfp && !isSc ? 33 : 38, r: 2.4, fill: isWan ? UP : DOWN, opacity: 0 }));
			const back = pic.appendChild(svg('circle', { cx: isSfp && !isSc ? 47 : 42, r: 2.4, fill: isWan ? DOWN : UP, opacity: 0 }));
			const num = E('small', {}, [ up ? '' : _('no link') ]);
			const tip = E('div', { 'class': 'ae-tip', 'role': 'tooltip' });
			const name = /^sfp(\d*)$/i.test(p.device)
				? p.device.replace(/^sfp(\d+)$/i, 'SFP $1').replace(/^sfp$/i, 'SFP')
				: p.role == 'wan' ? 'WAN' : p.role == 'lan' && this.jacks?.[p.device] ? 'LAN' : p.device.replace(/^lan(\d+)$/, 'LAN $1');

			return {
				id: isWan ? 'net' : 'dev:' + p.device, device: p.device, name, tip, up, led, down, back, num, phase: 0, a: 0, b: 0,
				node: E('button', {
					'type': 'button',
					'class': up ? 'up' : '',
					'mouseenter': () => this.portTip(p.device),
					'focus': () => this.portTip(p.device),
					'click': () => {
						if (up) {
							this.sel = isWan ? 'net' : 'dev:' + p.device;
							this.drawTopo();
							this.paint();
						}
					}
				}, [
					pic, E('b', {}, [ name ]),
					E('span', { 'style': 'color:' + (up ? color : 'inherit') }, [ !up ? '–' : speed >= 1000 ? speed / 1000 + ' GbE' : speed > 0 ? speed + ' Mbit' : _('Connected') ]),
					num, tip
				])
			};
		});
		this.portBox.replaceChildren(...this.ports.map((p) => p.node));
	},

	/* technical details of one jack, shown while it is hovered or focused */
	portTip(device) {
		const p = this.ports.find((x) => x.device == device), d = this.model.devs[device], link = this.jackLink(device);

		if (!p || !d)
			return;

		const s = d.stats || {}, mod = this.sfp?.[device], num = (v) => (v || 0).toLocaleString(), size = (v) => '%1024.2mB'.format(v || 0);
		const nets = this.model.ifaces.filter((i) => i.device && (i.device == device || i.device == d.master || lib.wanDev(i, this.model.devs) == device)).map((i) => i.interface);
		const bad = (v) => v > 0 ? 'color:' + AMBER : '';
		const rows = [
			[ _('Interface'), d.master ? _('%s in %s').format(device, d.master) : device ],
			[ _('Networks'), nets.join(', ') || _('none') ],
			[ _('Link'), p.up ? (link.duplex == 'half' ? _('%s Mbit/s, half duplex') : _('%s Mbit/s, full duplex')).format(link.speed > 0 ? link.speed : '?') : _('down', 'link') ],
			[ _('Module'), mod ? [ mod.vendor, mod.part ].filter(Boolean).join(' ') : null ],
			[ _('Connector'), mod ? (mod.name ? '%s (%s)'.format(mod.name, mod.code) : mod.code) : null ],
			[ 'MAC', (d.mac || '').toUpperCase() ],
			[ 'MTU', d.mtu ],
			[ _('Received'), _('%s (%s packets)').format(size(s.rx_bytes), num(s.rx_packets)) ],
			[ _('Sent'), _('%s (%s packets)').format(size(s.tx_bytes), num(s.tx_packets)) ],
			[ _('Multicast'), num(s.multicast) ],
			[ _('Errors'), _('%s in, %s out').format(num(s.rx_errors), num(s.tx_errors)), bad(s.rx_errors + s.tx_errors) ],
			[ _('Dropped'), _('%s in, %s out').format(num(s.rx_dropped), num(s.tx_dropped)), bad(s.rx_dropped + s.tx_dropped) ],
			[ _('Collisions'), num(s.collisions), bad(s.collisions) ],
			[ _('Link changes'), num(d.link?.changes) ]
		].filter((x) => x[1] != null && x[1] !== '');

		p.tip.replaceChildren(E('strong', {}, [ p.name ]), E('dl', {}, rows.flatMap((x) => [
			E('dt', {}, [ x[0] ]), E('dd', x[2] ? { 'style': x[2] } : {}, [ String(x[1]) ])
		])));
	},


	/* selectable interfaces for the custom Interfaces tile */
	ifaceCandidates() {
		const { devs, ifaces, mwan3 } = this.model, mwanIfs = mwan3?.interfaces || {};
		const list = [], usedDevs = new Set();

		for (const i of (ifaces || [])) {
			if (!i.interface || i.interface == 'loopback')
				continue;

			const devName = i.l3_device || i.device || '';
			const statDev = (typeof lib.wanDev == 'function' ? lib.wanDev(i, devs) : null) || devName;
			const dev = devs[statDev] || devs[devName] || null;
			const base = i.interface.replace(/_[46]$/, '');
			const ms = mwanIfs[i.interface] || (base != i.interface ? mwanIfs[base] : null);
			const mwanStatus = ms?.enabled ? ms.status : (i.data?.mwan3_status || null);
			const mwanOff = [ 'offline', 'disconnecting', 'connecting' ].includes(mwanStatus);
			const kind = ifaceKind(i, devName || statDev, dev, this.sfp);
			const up = !!i.up && (!dev?.link || dev.link.carrier !== false);
			const isUpstream = [ 'wwan', 'vpn', 'usb' ].includes(kind) || (i.route || []).some((r) => r.mask == 0);

			if (devName)
				usedDevs.add(devName);

			list.push({
				key: 'if:' + i.interface,
				name: i.interface,
				iface: i,
				devName,
				statDev,
				dev,
				kind,
				kindLabel: ifaceKindLabel(kind, i.proto, this.sfp?.[statDev] || this.sfp?.[devName]),
				up,
				mwanStatus,
				mwanOff,
				isUpstream,
				speed: dev?.link?.speed || 0
			});
		}

		for (const dname in (devs || {})) {
			if (dname == 'lo' || /^ifb/.test(dname) || usedDevs.has(dname))
				continue;

			const dev = devs[dname];
			const kind = ifaceKind(null, dname, dev, this.sfp);
			const up = dev.up !== false && (!dev.link || dev.link.carrier !== false);
			const isUpstream = [ 'wwan', 'vpn', 'usb' ].includes(kind) || dname == this.wanDev();

			list.push({
				key: 'dev:' + dname,
				name: dname,
				iface: null,
				devName: dname,
				statDev: dname,
				dev,
				kind,
				kindLabel: ifaceKindLabel(kind, '', this.sfp?.[dname]),
				up,
				mwanStatus: null,
				mwanOff: false,
				isUpstream,
				speed: dev.link?.speed || 0
			});
		}

		const rank = (c) => c.kind == 'wwan' ? 0 : c.kind == 'vpn' ? 1 : c.isUpstream ? 2 : c.iface ? 3 : 4;

		return list.sort((a, b) => rank(a) - rank(b) || L.naturalCompare(a.name, b.name));
	},

	selectedIfaces(cands) {
		const raw = lib.load('ifaces', null);

		if (raw != null) {
			try {
				const arr = JSON.parse(raw);
				if (Array.isArray(arr))
					return arr;
			}
			catch (e) { /* fall through to auto-detect */ }
		}

		/* first visit: auto-pick up to 2 cellular/USB or non-builtin WAN links */
		const builtin = new Set((this.builtin || []).map((p) => p.device));

		return cands.filter((c) =>
			c.iface && (c.kind == 'wwan' || c.kind == 'usb' || (c.isUpstream && c.statDev && !builtin.has(c.statDev)))
		).slice(0, 2).map((c) => c.key);
	},

	toggleIface(key) {
		const cands = this.ifaceCandidates();
		const cur = this.selectedIfaces(cands);
		const next = cur.includes(key) ? cur.filter((k) => k != key) : [ ...cur, key ];

		lib.store('ifaces', JSON.stringify(next));
		this.ifaceKey = null;
		this.showIfaces(true);
		this.renderIfacePicker();
	},

	renderIfacePicker() {
		if (!this.model)
			return;

		const cands = this.ifaceCandidates();
		const picked = new Set(this.selectedIfaces(cands));

		this.ifacePickBox.replaceChildren(
			E('div', { 'style': 'font-size:11px;color:rgb(var(--ae-muted-rgb));margin-bottom:6px' }, [
				_('Select interfaces to monitor (saved in this browser)')
			]),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:4px' }, cands.map((c) => {
				const on = picked.has(c.key);
				const sub = [ c.devName && c.devName != c.name ? c.devName : null, c.kindLabel ].filter(Boolean).join(' • ');

				return E('button', {
					'type': 'button',
					'style': [
						'display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;',
						'padding:5px 8px;border-radius:7px;cursor:pointer;text-align:left;font-size:12px;',
						'color:rgb(var(--ae-text-rgb));',
						on ? 'background:rgba(var(--ae-cyan-rgb),.16);border:1px solid rgba(var(--ae-cyan-rgb),.5)'
							: 'background:transparent;border:1px solid rgba(var(--ae-line-rgb),.2)'
					].join(''),
					'click': () => this.toggleIface(c.key)
				}, [
					E('span', { 'style': 'display:flex;align-items:center;gap:6px;min-width:0' }, [
						E('i', { 'style': 'width:7px;height:7px;border-radius:50%;flex:none;background:' + (c.up ? (c.mwanOff ? AMBER : UP) : 'var(--ae-jack-off)') }),
						E('b', { 'style': 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, [ c.name ]),
						sub ? E('small', { 'style': 'color:rgb(var(--ae-muted-rgb));white-space:nowrap' }, [ sub ]) : ''
					]),
					E('span', { 'style': 'font-size:11px;font-weight:600;color:' + (on ? DOWN : 'rgb(var(--ae-muted-rgb))') }, [ on ? '✓' : '+' ])
				]);
			}))
		);
	},

	/* column span matching the Ports tile's cell width, gap, and side margins */
	ifaceSize(count) {
		const n = count ?? this.ifaceItems.length;
		const min = this.ifacePickOpen ? 6 : 3;

		if (!n)
			return this.ifacePickOpen ? 6 : 5;

		const p = Math.max(4, Math.min(8, this.ports.length || 6));
		const gridW = this.tiles.grid?.clientWidth || 0;

		if (!gridW)
			return Math.min(24, Math.max(min, Math.round(1 + n * 14 / p)));

		const chrome = 38;
		const step = (gridW + 14) / 24;
		const portsW = Math.max(92, 15 * step - 14 - chrome);
		const portW = Math.max(92, (portsW - (p - 1) * 8) / p);
		const need = n * portW + (n - 1) * 8 + chrome;
		let sp = Math.min(24, Math.max(min, Math.floor((need + 14) / step + .35)));

		while (sp < 24 && (sp * step - 14 - chrome) < n * 92 + (n - 1) * 8)
			sp++;

		return sp;
	},

	syncIfaceSize(glide) {
		this.tiles.setSize?.('ifaces', this.ifaceSize(), glide);
	},

	/* user-selected interfaces with type-specific SVG graphics and live traffic */
	showIfaces(glide) {
		const cands = this.ifaceCandidates();
		const byKey = Object.fromEntries(cands.map((c) => [ c.key, c ]));
		const keys = this.selectedIfaces(cands);
		const list = keys.map((k) => byKey[k]).filter(Boolean);
		const activeWan = this.model.wan?.interface || null;
		const key = JSON.stringify([ activeWan, list.map((c) => [ c.key, c.up, c.mwanOff, c.speed, c.kind, this.sfp?.[c.statDev]?.connector ?? null ]) ]);

		if (this.ifacePickOpen)
			this.renderIfacePicker();

		if (key == this.ifaceKey) {
			this.syncIfaceSize();
			return;
		}

		this.ifaceKey = key;
		this.ifaceGraphLink.hidden = !list.length;

		if (!list.length) {
			this.ifaceItems = [];
			this.ifaceBox.replaceChildren(E('div', {
				'style': 'font-size:12px;color:rgb(var(--ae-muted-rgb));padding:18px 6px;text-align:center;width:100%'
			}, [ _('Click + Add to monitor an interface') ]));
			this.syncIfaceSize(glide);
			return;
		}

		this.ifaceItems = list.map((c) => {
			const mod = this.sfp?.[c.statDev] || this.sfp?.[c.devName];
			const isSc = c.kind == 'sfp' && mod?.connector == 1;
			const color = c.up && c.mwanOff ? AMBER : ifaceColor(c.kind, c.up, c.speed);
			const { pic, led, down, back } = drawIfaceSvg(c.kind, c.up, color, c.speed, isSc, c.isUpstream);
			const num = E('small', {}, [ c.up ? '' : _('no link') ]);
			const tip = E('div', { 'class': 'ae-tip', 'role': 'tooltip' });
			const badge = !c.up ? '–'
				: c.mwanOff ? _('offline')
				: [ 'wwan', 'vpn', 'bridge', 'wifi' ].includes(c.kind) ? c.kindLabel
				: c.speed >= 1000 ? c.speed / 1000 + ' GbE'
				: c.speed > 0 ? c.speed + ' Mbit'
				: c.kindLabel;
			const id = 'iface:' + c.key;

			return {
				id, key: c.key, name: c.name, device: c.statDev, devName: c.devName, iface: c.iface,
				kind: c.kind, kindLabel: c.kindLabel, isUpstream: c.isUpstream, mwanStatus: c.mwanStatus,
				mwanOff: c.mwanOff, tip, up: c.up, led, down, back, num, phase: 0, a: 0, b: 0,
				node: E('button', {
					'type': 'button',
					'class': c.up ? 'up' : '',
					'mouseenter': () => this.ifaceTip(c.key),
					'focus': () => this.ifaceTip(c.key),
					'click': () => {
						this.sel = id;
						this.drawTopo();
						this.paint();
					}
				}, [
					pic, E('b', {}, [ c.name ]),
					E('span', { 'style': 'color:' + (c.up ? color : 'inherit') }, [ badge ]),
					num, tip
				])
			};
		});

		this.ifaceBox.replaceChildren(...this.ifaceItems.map((p) => p.node));
		this.syncIfaceSize(glide);
	},

	/* technical details of a monitored interface on hover/focus */
	ifaceTip(key) {
		const p = (this.ifaceItems || []).find((x) => x.key == key);

		if (!p)
			return;

		const d = this.model.devs[p.device] || this.model.devs[p.devName];
		const iface = p.iface ? this.model.ifaces.find((i) => i.interface == p.iface.interface) : null;
		const s = d?.stats || {}, mod = this.sfp?.[p.device] || this.sfp?.[p.devName];
		const num = (v) => (v || 0).toLocaleString(), size = (v) => '%1024.2mB'.format(v || 0);
		const bad = (v) => v > 0 ? 'color:' + AMBER : '';
		const v4 = iface?.['ipv4-address']?.[0];
		const gw = iface?.route?.find((r) => r.mask == 0)?.nexthop;
		const devLabel = p.devName && p.device && p.devName != p.device ? '%s → %s'.format(p.devName, p.device) : (p.device || p.devName || '–');
		const rows = [
			[ _('Device'), devLabel ],
			[ _('Type'), p.kindLabel ],
			[ _('Protocol'), iface?.proto ],
			[ 'mwan3', p.mwanStatus, p.mwanOff ? 'color:' + AMBER : (p.mwanStatus == 'online' ? 'color:' + UP : '') ],
			[ 'IP', v4 ? '%s/%d'.format(v4.address, v4.mask) : d?.ipaddrs?.[0]?.address ],
			[ _('Gateway'), gw ],
			[ _('Connected'), iface?.up ? '%t'.format(iface.uptime) : null ],
			[ _('Link'), p.up && d?.link?.speed > 0 ? (d.link.duplex == 'half' ? _('%s Mbit/s, half duplex') : _('%s Mbit/s, full duplex')).format(d.link.speed) : (p.up ? _('up') : _('down', 'link')) ],
			[ _('Module'), mod ? [ mod.vendor, mod.part ].filter(Boolean).join(' ') : null ],
			[ _('Connector'), mod ? (mod.name ? '%s (%s)'.format(mod.name, mod.code) : mod.code) : null ],
			[ 'MAC', d?.mac ? d.mac.toUpperCase() : null ],
			[ 'MTU', d?.mtu ],
			[ _('Received'), d?.stats ? _('%s (%s packets)').format(size(s.rx_bytes), num(s.rx_packets)) : null ],
			[ _('Sent'), d?.stats ? _('%s (%s packets)').format(size(s.tx_bytes), num(s.tx_packets)) : null ],
			[ _('Errors'), d?.stats ? _('%s in, %s out').format(num(s.rx_errors), num(s.tx_errors)) : null, bad((s.rx_errors || 0) + (s.tx_errors || 0)) ],
			[ _('Dropped'), d?.stats ? _('%s in, %s out').format(num(s.rx_dropped), num(s.tx_dropped)) : null, bad((s.rx_dropped || 0) + (s.tx_dropped || 0)) ]
		].filter((x) => x[1] != null && x[1] !== '');

		p.tip.replaceChildren(E('strong', {}, [ p.name ]), E('dl', {}, rows.flatMap((x) => [
			E('dt', {}, [ x[0] ]), E('dd', x[2] ? { 'style': x[2] } : {}, [ String(x[1]) ])
		])));
	},

	portRates(t) {
		for (const p of [ ...this.ports, ...(this.ifaceItems || []) ]) {
			const h = this.hists[p.id] || [];

			if (p.up)
				p.num.textContent = '↓ %s ↑ %s'.format(short(this.at('rx', t, (v) => v, h)), short(this.at('tx', t, (v) => v, h)));
		}
	},

	/* activity light and dots on the cable follow the port's traffic */
	blink(dt) {
		const top = this.ceiling(), t = this.clock();

		for (const p of [ ...this.ports, ...(this.ifaceItems || []) ]) {
			if (!p.up)
				continue;

			const h = this.hists[p.id] || [];
			const rx = this.at('rx', t, (v) => v, h), tx = this.at('tx', t, (v) => v, h);
			const busy = this.level(Math.max(rx, tx), top), on = this.motion && Math.max(rx, tx) > 500;

			p.phase += dt * (1 + busy * 4);
			p.led.setAttribute('opacity', on ? (.25 + .75 * (Math.sin(p.phase * 6.283) > 0)).toFixed(2) : 1);

			/* towards the device leaves a LAN jack, but enters the WAN one */
			const upDir = p.id == 'net' || p.isUpstream;
			for (const [ dot, bits, key, out ] of [ [ p.down, upDir ? tx : rx, 'a', 1 ], [ p.back, upDir ? rx : tx, 'b', -1 ] ]) {
				const show = this.motion && bits > 500;

				p[key] = (p[key] + dt * (.5 + 2 * this.level(bits, top))) % 1;
				dot.setAttribute('opacity', show ? 1 : 0);
				dot.setAttribute('cy', (60 + 34 * (out > 0 ? p[key] : 1 - p[key])).toFixed(1));
			}
		}
	},

	/* layout and time span only matter while the graphs are shown */
	showTempTools() {
		this.tempModeToggle.style.display = this.tempChartsOn ? '' : 'none';
		this.tempWinWrap.style.display = this.tempChartsOn ? 'inline-flex' : 'none';
	},

	setTempWinMenu(open) {
		this.tempWinMenuOpen = open;
		this.tempWinMenu.style.display = open ? 'flex' : 'none';
		this.tempWinBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
	},

	updateTempWinMenu() {
		for (const btn of this.tempWinMenu.children) {
			const on = +btn.getAttribute('data-sec') == this.tempWin;

			btn.setAttribute('aria-selected', on ? 'true' : 'false');
			btn.style.cssText = [
				'display:block;width:100%;padding:4px 9px;border:0;border-radius:7px;',
				'text-align:left;font:11px/1.4 var(--font-mono);cursor:pointer;box-shadow:none;',
				on ? 'background:rgba(var(--ae-cyan-rgb),.18);color:var(--ae-cyan);font-weight:600'
					: 'background:none;color:var(--ae-text)'
			].join('');
		}
	},

	recordTemps(list) {
		const now = Date.now() / 1000;

		for (const s of (list || [])) {
			if (!s?.tech || !Number.isFinite(s.temp))
				continue;

			const h = this.tempHists[s.tech] ||= [];

			h.push({ t: now, v: s.temp });
			this.tempHists[s.tech] = compactTempHist(h, now);
		}

		if (now - this.tempSavedAt >= 15) {
			this.tempSavedAt = now;
			writeTempHists(this.tempHists);
		}
	},

	syncTempChartHeight() {
		if (!this.tempChartBox || !this.tempChartsOn)
			return;

		const count = (this.sensors || []).length;

		if (!count)
			return;

		const refH = this.ifaceItems?.[0]?.node?.offsetHeight || this.ports?.[0]?.node?.offsetHeight || 192;
		const tempH = this.tempBox?.offsetHeight || 34;

		if (this.tempChartMode == 'combined') {
			this.tempChartBox.style.gridTemplateColumns = 'minmax(0, 1fr)';
			this.tempChartBox.style.gap = '0';

			if (this.tempCombined) {
				const minH = Math.min(240, Math.max(150, Math.min(count, 8) * 34 + 18));
				const avail = refH - tempH - 12;
				const h = Math.max(minH, Math.min(240, Math.floor(avail)));

				this.tempCombined.plot.style.height = h + 'px';
			}

			return;
		}

		const boxW = this.tempChartBox.clientWidth || this.tempBox?.clientWidth || 600;
		const cols = boxW >= count * 118 ? count : Math.max(1, Math.floor((boxW + 12) / 145));
		const rows = Math.ceil(count / cols);
		const gapY = 8;
		const gapX = cols == count && tempH < 60 ? 22 : 12;
		const avail = refH - tempH - 12 - (rows - 1) * gapY;
		const h = Math.max(58, Math.min(120, Math.floor(avail / rows)));

		this.tempChartBox.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
		this.tempChartBox.style.gap = `${gapY}px ${gapX}px`;

		for (const c of (this.tempCharts || []))
			c.box.style.height = h + 'px';
	},

	showTemps() {
		const list = this.sensors || [];

		this.tiles.setEmpty('temps', !list.length);
		this.tempBox.replaceChildren(...list.map((s) => {
			const limit = s.limit || 110, rgb = lib.css(lib.heat(s.temp, s)), b = lib.bands(s), z = lib.zone(s.temp, s);
			const at = (c) => Math.max(0, Math.min(100, c / limit * 100)).toFixed(1) + '%';
			const help = _('Normal below %s, warm from %s, hot from %s. Limit %s.').format(lib.temp(b.warm), lib.temp(b.warm), lib.temp(b.hot), lib.temp(limit));

			return E('div', { 'title': s.tech + ' • ' + help }, [
				E('span', {}, [ s.name, ' ', E('small', { 'style': 'color:' + lib.css(z.key) }, [ z.word ]) ]),
				E('b', { 'style': 'color:' + rgb }, [ lib.temp(s.temp) ]),
				E('div', { 'class': 'ae-bar' }, [
					E('i', { 'style': 'background:%s;width:%s'.format(rgb, at(s.temp)) }),
					E('u', { 'style': 'left:' + at(b.warm) }),
					E('u', { 'style': 'left:' + at(b.hot) })
				])
			]);
		}));

		const techs = list.map((s) => s.tech);

		if (this.tempOrder.length != techs.length || techs.some((t) => !this.tempOrder.includes(t)))
			this.tempOrder = list.slice().sort((a, b) => b.temp - a.temp).map((s) => s.tech);

		const key = JSON.stringify([ this.tempChartMode, list.map((s) => [ s.tech, s.name ]) ]);

		if (key != this.tempChartKey) {
			this.tempChartKey = key;

			if (this.tempChartMode == 'combined') {
				const legend = E('div', { 'class': 'ae-legend', 'style': 'display:none;margin:0 0 6px;font-size:11px' });
				const canvas = E('canvas', {
					'role': 'img',
					'aria-label': _('Temperatures'),
					'style': 'position:absolute;inset:0;width:100%;height:100%'
				});
				const span = E('span', {
					'style': 'position:absolute;left:0;bottom:2px;pointer-events:none;font:9.5px var(--font-mono);color:var(--ae-muted);opacity:.78'
				});
				const plot = E('div', {
					'class': 'ae-mini',
					'style': 'position:relative;height:160px'
				}, [ canvas, span ]);
				const wrap = E('div', { 'style': 'min-width:0' }, [ legend, plot ]);

				this.tempCharts = [];
				this.tempCombined = { canvas, span, legend, plot, wrap };
				this.tempChartBox.replaceChildren(wrap);
			}
			else {
				this.tempCombined = null;
				this.tempCharts = list.map((s) => {
					const canvas = E('canvas', {
						'role': 'img',
						'aria-label': s.name,
						'style': 'position:absolute;inset:0;width:100%;height:100%'
					});
					const title = E('span', {
						'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
					}, [ s.name ]);
					const range = E('span', {
						'style': 'font-family:var(--font-mono);white-space:nowrap'
					});
					const span = E('span', {
						'style': 'position:absolute;left:0;bottom:2px;pointer-events:none;font:9.5px var(--font-mono);color:var(--ae-muted);opacity:.78'
					});
					const box = E('div', {
						'class': 'ae-mini',
						'title': s.tech,
						'style': 'position:relative;height:112px'
					}, [
						canvas,
						E('div', {
							'style': 'position:absolute;top:0;left:0;right:38px;display:flex;justify-content:space-between;gap:6px;pointer-events:none;font-size:10px;line-height:1.2;color:var(--ae-muted)'
						}, [ title, range ]),
						span
					]);

					return { tech: s.tech, sensor: s, canvas, range, span, box };
				});
				this.tempChartBox.replaceChildren(...this.tempCharts.map((c) => c.box));
			}

			requestAnimationFrame(() => { this.syncTempChartHeight(); this.drawTempCharts(true); });
		}
		else if (this.tempChartMode == 'separate') {
			for (let i = 0; i < this.tempCharts.length; i++)
				this.tempCharts[i].sensor = list[i];
		}

		this.syncTempChartHeight();
		this.drawTempCharts(true);
	},

	drawTempCharts(force) {
		if (!this.tempChartsOn)
			return;

		const combined = this.tempChartMode == 'combined';

		if (combined ? !this.tempCombined : !this.tempCharts?.length)
			return;

		const nowPerf = performance.now() / 1000;

		if (!force && this.motion && Math.abs(nowPerf - this.lastTempDraw) < .08)
			return;

		this.lastTempDraw = nowPerf;

		const now = Date.now() / 1000;
		const win = this.tempWin || 180;
		const winLbl = tempWindowLabel(win);
		const fmtMark = (c) => lib.fahrenheit() ? Math.round(c * 9 / 5 + 32) + '°' : c + '°';

		if (combined) {
			const c = this.tempCombined, list = this.sensors || [];

			if (!list.length)
				return;

			const byTech = Object.fromEntries(list.map((s) => [ s.tech, s ]));
			const ordered = (this.tempOrder?.length ? this.tempOrder : list.map((s) => s.tech))
				.map((tech) => byTech[tech]).filter((s) => s).slice(0, 8);
			const short = (v) => lib.temp(v).replace(/ .*$/, '°');
			const wide = (c.plot.clientWidth || this.tempChartBox.clientWidth || 0) >= 520;
			let newest = 0, spanAvail = 0, loAll = Infinity, maxLimit = 90;
			const rows = [];

			for (const s of ordered) {
				const hist = this.tempHists[s.tech] || [];

				if (!hist.length)
					continue;

				const firstT = hist[0].t, lastT = hist[hist.length - 1].t;

				newest = Math.max(newest, lastT);
				spanAvail = Math.max(spanAvail, lastT - firstT);
				maxLimit = Math.max(maxLimit, s.limit || 105);
				rows.push({ s, hist });
			}

			if (!rows.length)
				return;

			const lag = this.motion && spanAvail > 3.2 ? Math.min(3.2, win * .05) : 0;
			const t = Math.min(now - lag, newest);

			for (const r of rows) {
				const vis = r.hist.filter((p) => p.t >= t - win);
				const vals = vis.length ? vis.map((p) => p.v) : [ r.hist[r.hist.length - 1].v ];

				r.lo = Math.min(...vals);
				r.hi = Math.max(...vals);
				loAll = Math.min(loAll, r.lo);
			}

			const min = loAll < 22 ? Math.max(0, Math.floor((loAll - 5) / 10) * 10) : 20;
			const max = Math.max(90, Math.min(120, Math.ceil((maxLimit + 5) / 10) * 10));
			const markVals = max <= 95 ? [ 35, 60, 85 ] : [ 40, 70, 100 ];
			const marks = markVals.filter((v) => v > min && v < max).map((v) => [ v, fmtMark(v) ]);
			const lanes = rows.map((r) => ({
				key: 'v',
				label: r.s.name,
				hist: r.hist,
				heat: (v) => lib.heat(v, r.s),
				tag: wide ? (v) => [
					r.s.name,
					lib.temp(v),
					r.lo == r.hi ? lib.zone(v, r.s).word : lib.zone(v, r.s).word + ' • ' + short(r.lo) + '–' + short(r.hi)
				] : null
			}));

			c.span.textContent = '-' + winLbl;
			lib.stream(c.canvas, lanes, t, {
				scale: lib.linear(min, max, marks),
				motion: this.motion,
				window: win,
				margin: wide ? 228 : 36
			});

			if (wide) {
				c.legend.style.display = 'none';
				c.legend.replaceChildren();
			}
			else {
				c.legend.style.display = 'flex';
				c.legend.replaceChildren(...rows.map((r) => {
					const v = lib.at('v', t, (x) => x, r.hist);

					return E('span', { 'style': 'color:' + lib.css(lib.heat(v, r.s)) }, [ r.s.name + ' ' + lib.temp(v) ]);
				}));
			}

			return;
		}

		for (const c of this.tempCharts) {
			const s = c.sensor, hist = this.tempHists[c.tech] || [];

			if (!hist.length)
				continue;

			const spanAvail = hist[hist.length - 1].t - hist[0].t;
			const lag = this.motion && spanAvail > 3.2 ? Math.min(3.2, win * .05) : 0;
			const t = Math.min(now - lag, hist[hist.length - 1].t);
			const vis = hist.filter((p) => p.t >= t - win);
			const vals = vis.length ? vis.map((p) => p.v) : [ hist[hist.length - 1].v ];
			const lo = Math.min(...vals), hi = Math.max(...vals);
			const min = lo < 22 ? Math.max(0, Math.floor((lo - 5) / 10) * 10) : 20;
			const max = Math.max(90, Math.min(120, Math.ceil(((s.limit || 105) + 5) / 10) * 10));
			const markVals = max <= 95 ? [ 35, 60, 85 ] : [ 40, 70, 100 ];
			const marks = markVals.filter((v) => v > min && v < max).map((v) => [ v, fmtMark(v) ]);

			c.range.textContent = lo == hi ? lib.temp(hi) : '%s–%s'.format(
				lib.fahrenheit() ? Math.round(lo * 9 / 5 + 32) : lo.toFixed(0),
				lib.temp(hi)
			);
			c.span.textContent = '-' + winLbl;

			lib.stream(c.canvas, [ { key: 'v', heat: (v) => lib.heat(v, s), hist } ], t, {
				scale: lib.linear(min, max, marks),
				motion: this.motion,
				window: win,
				margin: 36
			});
		}
	},

	/* every tunnel the router has: netifd interfaces first, then bare devices */
	tunnels() {
		const { ifaces, devs } = this.model, wg = this.wg || {}, out = [], seen = new Set();

		for (const i of ifaces) {
			if (!VPN_PROTO[i.proto])
				continue;

			const dev = i.l3_device || i.device || (i.proto == 'wireguard' ? i.interface : null);

			seen.add(dev);
			out.push({ name: i.interface, kind: VPN_PROTO[i.proto], dev, up: !!i.up, uptime: i.up ? i.uptime : null,
				ip: i['ipv4-address']?.[0]?.address, wg: wg[dev] });
		}

		for (const d in devs) {
			const k = VPN_DEV.find(([ re ]) => re.test(d));

			if (k && !seen.has(d))
				out.push({ name: d, kind: k[1], dev: d, up: devs[d].up !== false, ip: devs[d].ipaddrs?.[0]?.address, wg: wg[d] });
		}

		return out.sort((a, b) => L.naturalCompare(a.name, b.name));
	},

	/* WireGuard is connected when a peer shook hands in the last 3 minutes;
	 * other tunnels only say whether they are up */
	vpnState(t) {
		if (!t.up)
			return { word: _('down'), color: ROSE };

		if (!t.wg)
			return { word: _('up'), color: UP };

		const peers = t.wg.peers || [];
		const last = Math.max(0, ...peers.map((p) => +p.latest_handshake || 0));

		if (last && Date.now() / 1000 - last < 180)
			return { word: _('connected'), color: UP, last };

		return { word: peers.length ? _('waiting for peer') : _('no peers'), color: AMBER, last };
	},

	/* the VPN tile only appears when the router has a tunnel */
	showVpn() {
		const list = this.model ? this.tunnels() : [];

		this.vpnList = list;
		this.tiles.setEmpty('vpn', !list.length);
		this.vpnBox.replaceChildren(...list.map((t) => {
			const s = this.vpnState(t), r = this.rates[t.dev] || { rx: 0, tx: 0 };
			const peer = (t.wg?.peers || []).find((p) => p.endpoint && p.endpoint != '(none)');
			const when = s.last ? _('last handshake %s ago').format('%t'.format(Math.max(0, Math.round(Date.now() / 1000 - s.last))))
				: t.uptime ? _('up for %s').format('%t'.format(t.uptime)) : null;
			const where = [ peer ? (peer.name ? peer.name + ' ' : '') + peer.endpoint : null, t.ip ].filter(Boolean).join(' • ');

			return E('div', { 'class': 'ae-vpn-row' }, [
				E('i', { 'class': 'ae-vpn-dot', 'style': 'background:' + s.color }),
				E('div', {}, [
					E('b', {}, [ t.name ]), ' ', E('span', { 'class': 'ae-tag', 'style': 'color:' + s.color }, [ s.word ]),
					E('small', {}, [ [ t.kind, when ].filter(Boolean).join(' • ') ]),
					...(where ? [ E('small', {}, [ where ]) ] : [])
				]),
				E('span', { 'class': 'ae-vpn-rate' }, [
					E('span', { 'style': 'color:' + DOWN }, [ '↓ ' + lib.rate(r.rx) ]),
					E('span', { 'style': 'color:' + UP }, [ '↑ ' + lib.rate(r.tx) ])
				])
			]);
		}));
	},

	/* channel, width and how full the air is. Networks on one radio share all
	 * three, so there is one line per radio */
	showBands() {
		const radios = {};

		for (const ap of this.model.aps)
			(radios[ap.radio] ||= []).push(ap);

		this.bands.replaceChildren(...Object.values(radios).map((list) => {
			const ap = list[0], busy = list.map((a) => this.survey[a.dev]?.pct).find((v) => v != null);
			const word = busy == null ? '' : busy < 30 ? _('clear', 'airtime') : busy < 60 ? _('moderate') : _('crowded');
			const color = busy == null ? '' : busy < 30 ? UP : busy < 60 ? AMBER : ROSE;

			return E('div', { 'title': list.map((a) => a.ssid).join(', ') }, [
				E('b', { 'style': 'color:' + lib.css(BAND_RGB[ap.band] || 'cyan') }, [ BANDS[ap.band] || ap.ssid ]),
				E('span', {}, [ _('ch %s • %s MHz').format(ap.channel || '?', (ap.htmode || '').replace(/\D/g, '') || '20') ]),
				E('span', { 'style': color ? 'color:' + color : '' }, [ busy == null ? '' : _('air %d%% busy, %s').format(busy, word) ])
			]);
		}));
	},

	/* share of the last few seconds the channel was in use by anyone */
	measureAir(ap, list) {
		const now = list.find((c) => c.mhz == ap.mhz), old = this.survey[ap.dev];

		if (!now?.active_time)
			return;

		const next = { active: now.active_time, busy: now.busy_time, mhz: ap.mhz, pct: old?.pct };

		if (old && old.mhz == ap.mhz && next.active > old.active)
			next.pct = Math.max(0, Math.min(100, Math.round(100 * (next.busy - old.busy) / (next.active - old.active))));

		this.survey[ap.dev] = next;
	},

	/* ports and Wi-Fi networks, each with the devices behind it */
	groups() {
		const { devs, aps, wan, known, table } = this.model;
		const parents = Object.values(devs).map((d) => d.parent);
		const own = new Set(Object.values(devs).map((d) => (d.mac || '').toLowerCase()).filter(Boolean));
		const person = (mac, extra) => {
			const k = known[mac] || {}, ip = k.ip || table[mac]?.ip;

			return Object.assign({
				id: mac, mac, ip, expires: k.expires, lease: !!k.lease, reserved: k.reserved, hostname: k.name, ip6: k.ip6,
				name: hostName(k.name) || ip || mac
			}, extra);
		};
		const byName = (a, b) => L.naturalCompare(a.name, b.name) || L.naturalCompare(a.id, b.id);

		/* the port the default gateway is learned on leads upstream: everything
		 * seen through it lives on the far side, so only the gateway is drawn */
		const nexthop = wan?.route?.find((r) => r.target == '0.0.0.0' && r.mask == 0)?.nexthop;
		const gwMac = nexthop && Object.keys(table).find((m) => table[m].ip == nexthop);

		const wanName = this.wanDev(wan, devs);
		/* a VLAN in the bridge counts as a port when it is a switch jack with a
		 * link, or when devices were learned on it */
		const learned = new Set(Object.keys(table).filter((m) => !own.has(m)).map((m) => table[m].dev));
		const isPort = (d) => d.devtype == 'dsa' || d.devtype == 'ethernet' ||
			(d.devtype == 'vlan' && (!!this.jacks?.[d.name] || learned.has(d.name)));
		const out = Object.values(devs).filter((d) =>
			isPort(d) && !d.wireless && this.mapLink(d.name).carrier &&
			d.master && d.name != wan?.l3_device && d.name != wanName && !parents.includes(d.name)
		).sort((a, b) => L.naturalCompare(a.name, b.name)).map((d) => {
			const speed = this.mapLink(d.name).speed;
			const rate = speed > 0 ? (speed >= 1000 ? speed / 1000 + ' GbE' : speed + ' M') : _('Connected');
			const macs = Object.keys(table).filter((m) => table[m].dev == d.name && !own.has(m));
			const uplink = gwMac && table[gwMac].dev == d.name;
			const hosts = (uplink ? [ gwMac ] : macs).map((m) => person(m, { wired: true })).sort(byName);

			return {
				id: 'dev:' + d.name, dev: d.name, name: d.name, wired: true, speed, uplink,
				note: uplink ? _('%s uplink').format(rate) : rate,
				upstream: uplink ? Math.max(0, macs.length - 1) : 0,
				total: hosts.length, all: hosts, hosts: hosts.slice(0, WIRED_MAX)
			};
		});

		for (const ap of aps) {
			const hosts = (ap.stations || []).map((st) => person(st.mac.toLowerCase(), { station: st })).sort(byName);

			out.push({
				id: 'dev:' + ap.dev, dev: ap.dev, radio: ap.radio, name: ap.ssid, note: BANDS[ap.band] || 'Wi-Fi',
				total: hosts.length, hosts
			});
		}

		return out;
	},

	/* one box per radio, each heading the networks it carries */
	radios(list) {
		const out = [];

		for (const ap of this.model.aps) {
			let r = out.find((r) => r.radio == ap.radio);

			if (!r)
				out.push(r = { id: 'radio:' + ap.radio, radio: ap.radio, band: ap.band, channel: ap.channel, htmode: ap.htmode, aps: [], ssids: [] });

			r.aps.push(ap);

			const g = list.find((g) => g.dev == ap.dev);

			if (g && !r.ssids.includes(g))
				r.ssids.push(g);
		}

		return out;
	},

	airtime(r) {
		return r.aps.map((a) => this.survey[a.dev]?.pct).find((v) => v != null);
	},

	radioNote(r) {
		const busy = this.airtime(r);

		return [ 'ch ' + (r.channel || '?'), busy == null ? null : _('air %d%%').format(busy) ].filter(Boolean).join(' • ');
	},

	/* one traffic history per item on the map, always as seen by the device:
	 * rx = towards it, tx = from it */
	measure(now, dt, old, stations) {
		const push = (id, r) => {
			const h = this.hists[id] ||= [];

			h.push({ t: now, rx: r.rx, tx: r.tx, all: r.rx + r.tx });

			while (h.length > 2 && h[1].t < now - WINDOW - LAG - 2)
				h.shift();
		};
		const wanName = this.wanDev();
		const wan = this.rates[wanName] || this.rates[this.model.wan?.l3_device] || { rx: 0, tx: 0 };

		push('net', wan);
		push('gw', wan);

		for (const grp of this.groups()) {
			const r = this.rates[grp.dev] || { rx: 0, tx: 0 }, total = { rx: r.tx, tx: r.rx };

			push(grp.id, total);

			for (const host of grp.hosts) {
				const a = old[host.mac], b = stations[host.mac];

				/* alone on its port or network: the port's counters are its own */
				if (grp.total == 1)
					push(host.id, total);
				else if (a && b)
					push(host.id, {
						rx: Math.max(0, b.tx.bytes - a.tx.bytes) * 8 / dt,
						tx: Math.max(0, b.rx.bytes - a.rx.bytes) * 8 / dt
					});
			}
		}

		const bands = {};

		for (const ap of this.model.aps) {
			const r = this.rates[ap.dev] || { rx: 0, tx: 0 }, b = bands[ap.band] ||= { rx: 0, tx: 0 };

			b.rx += r.tx;
			b.tx += r.rx;
		}

		for (const b in bands)
			push('band:' + b, bands[b]);

		for (const r of this.radios([]))
			push(r.id, r.aps.reduce((n, ap) => {
				const x = this.rates[ap.dev] || { rx: 0, tx: 0 };

				return { rx: n.rx + x.tx, tx: n.tx + x.rx };
			}, { rx: 0, tx: 0 }));

		for (const item of (this.ifaceItems || [])) {
			const r = this.rates[item.device] || this.rates[item.devName] || { rx: 0, tx: 0 };

			push(item.id, item.isUpstream ? r : { rx: r.tx, tx: r.rx });
		}

		for (const id in this.hists)
			if (this.hists[id][this.hists[id].length - 1].t < now - WINDOW * 2)
				delete this.hists[id];
	},

	signalColor(dbm) {
		return lib.css(lib.signal(dbm));
	},

	drawTopo() {
		const w = this.topo.clientWidth;

		if (!this.model)
			return;

		const list = this.groups();

		/* map hidden: the Internet tile still shows what is picked elsewhere */
		if (!w) {
			this.links = [];
			this.boxes = {};
			this.topoKey = null;
			this.inspect(list);
			return;
		}

		const key = JSON.stringify([ w, this.model.wan?.interface || null, list.map((g) => [ g.id, g.radio, g.name, g.note, g.total, g.upstream, g.hosts.map((h) => [ h.id, h.name, h.ip, !!h.reserved ]) ]) ]);

		/* same picture: only the traffic and signal change */
		if (key != this.topoKey) {
			this.topoKey = key;
			this.layout(w, list);
		}

		const signal = {};

		for (const r of this.radios(list))
			if (this.radioNotes?.[r.id])
				this.radioNotes[r.id].textContent = clip(this.radioNote(r), this.radioNotes[r.id].chars);

		list.forEach((g) => g.hosts.forEach((h) => { signal[h.id] = h.station?.signal; }));

		for (const l of this.links) {
			const h = this.hists[l.id], r = h?.[h.length - 1];

			l.down.bits = r?.rx || 0;
			l.up.bits = r?.tx || 0;

			if (signal[l.id] != null)
				l.path.style.stroke = this.signalColor(signal[l.id]);

			if (l.shared && !r) {
				l.label.textContent = _('shared', 'map');
				l.label2.textContent = _('port', 'map');
			}
			else {
				l.label.textContent = '↓ ' + short(l.down.bits);
				l.label2.textContent = '↑ ' + short(l.up.bits);
			}
		}

		this.inspect(list);
	},

	/* Internet and router across the top, the wired ports stacked beside the
	 * router with their devices on the right, then one column per radio with
	 * its networks hanging below it. Too narrow for the wired stack beside the
	 * router: it drops into the first column instead */
	layout(w, list) {
		const row = 60, bh = 48, gap = 18, fan = 46, rad = 10, gut = 16;
		const bw = Math.max(110, Math.min(150, (w - 2 - fan - gut) / 2.07)), hw = Math.min(160, bw * 1.07);
		const block = gut + bw + fan + hw;
		const wired = list.filter((g) => g.wired), radios = this.radios(list).filter((r) => r.ssids.length);
		const rows = (g) => Math.max(1, g.hosts.length + (g.total > g.hosts.length || g.upstream ? 1 : 0));
		const wide = w >= bw * 2 + 100 + block;

		/* header: the first port sits on the Internet - router line */
		const n0 = wide && wired.length ? rows(wired[0]) : 1;
		const cy = Math.max(26 + bh / 2, 8 + n0 * row / 2);
		const left = bw / 2 + 1;
		const routerX = wide ? left + bw + 60 : left + gut, netX = wide ? left : w - bw / 2 - 1;
		const busX = routerX + bw / 2 + 20, portX = busX + 20 + bw / 2;
		let at = cy - n0 * row / 2;
		const ports = [];

		if (wide)
			for (const g of wired) {
				ports.push({ g, top: at, n: rows(g), x: portX });
				at += rows(g) * row + 8;
			}

		const headH = Math.max(cy + bh / 2, at - 8) + 8;

		/* columns: the wired stack (when narrow) first, then each radio into the shortest */
		const cols = Math.max(1, Math.min(Math.floor((w + 24) / (block + 24)), radios.length + (wide ? 0 : 1)));
		const colW = (w - 1) / cols, top = headH + 34, fill = new Array(cols).fill(top);
		/* each column keeps a gutter on its left for feeds to boxes lower down */
		const colX = (c) => c * colW + 1 + gut + bw / 2;
		const first = new Array(cols).fill(true);
		const place = [];

		if (!wide && wired.length) {
			for (const g of wired) {
				ports.push({ g, top: fill[0], n: rows(g), x: colX(0), drop: true, head: first[0] });
				first[0] = false;
				fill[0] += rows(g) * row + gap;
			}
		}

		for (const r of radios) {
			const c = fill.indexOf(Math.min(...fill)), y = fill[c];
			let sy = y + row;
			const ssids = r.ssids.map((g) => {
				const p = { g, top: sy, n: rows(g) };

				sy += p.n * row + gap;
				return p;
			});

			place.push({ r, x: colX(c), y, ssids, head: first[c] });
			first[c] = false;
			fill[c] = sy + gap;
		}

		const h = Math.max(headH, ...fill) - gap + 6;
		const root = svg('svg', { width: w, height: h, viewBox: '0 0 %d %d'.format(w, h), role: 'group', 'aria-label': _('Network map') });
		const wires = root.appendChild(svg('g', {})), dots = root.appendChild(svg('g', {})), nodes = root.appendChild(svg('g', {}));

		this.links = [];
		this.dots = dots;
		this.boxes = {};
		this.radioNotes = {};

		const box = (id, x, y, name, note, color, width) => {
			const pick = (ev) => {
				ev.preventDefault();
				this.sel = id;
				this.drawTopo();
				this.paint();
			};
			const n = svg('g', { 'class': 'ae-node', tabindex: 0, role: 'button', 'aria-label': name });
			const chars = Math.floor((width - 10) / 6.7);
			/* long names get a smaller font before they get cut */
			const size = Math.max(9, Math.min(11, 11 * chars / Math.max(1, name.length)));
			const fits = Math.floor((width - 10) / (6.7 * size / 11));
			const label = svg('text', { x, y: y - (note == null ? 5 : 10), fill: color }, clip(name, fits));

			if (size < 11)
				label.style.fontSize = size.toFixed(1) + 'px';

			n.appendChild(svg('title', {}, name));
			n.appendChild(svg('rect', { x: x - width / 2, y: y - bh / 2, width, height: bh, rx: 10, stroke: color }));
			n.appendChild(label);

			if (note != null) {
				n.note = n.appendChild(svg('text', { x, y: y + 3, 'class': 'ae-note' }, clip(note, chars)));
				n.note.chars = chars;
			}

			n.bw = width;
			n.addEventListener('click', pick);
			n.addEventListener('keydown', (ev) => { if (ev.key == 'Enter' || ev.key == ' ') pick(ev); });
			nodes.appendChild(n);
			this.boxes[id] = n;

			return n;
		};

		const link = (id, d, node, x, y, opts) => {
			const path = wires.appendChild(svg('path', { d, 'class': 'ae-wire' }));
			const label = node.appendChild(svg('text', { x: x - node.bw * .23, y, 'class': 'ae-rate', style: 'fill:' + DOWN }));
			const label2 = node.appendChild(svg('text', { x: x + node.bw * .23, y, 'class': 'ae-rate', style: 'fill:' + UP }));

			this.links.push(Object.assign({
				id, path, label, label2, len: 0, max: 5,
				down: { bits: 0, dots: [], pos: 0 }, up: { bits: 0, dots: [], pos: 0 }
			}, opts));
		};
		const curve = (ax, ay, bx, by) => Math.abs(ay - by) < 1 ? `M${ax} ${ay} H${bx}` : `M${ax} ${ay} C${(ax + bx) / 2} ${ay} ${(ax + bx) / 2} ${by} ${bx} ${by}`;
		/* across, then down, with rounded corners */
		const drop = (ax, ay, by, bx, cy2) => {
			if (Math.abs(ax - bx) < 1)
				return `M${ax} ${ay} V${by}`;

			const dir = Math.sign(bx - ax), r1 = Math.min(rad, Math.abs(bx - ax) / 2);

			return `M${ax} ${ay} V${cy2 - r1} Q${ax} ${cy2} ${ax + dir * r1} ${cy2} H${bx - dir * r1} Q${bx} ${cy2} ${bx} ${cy2 + r1} V${by}`;
		};
		/* to a box lower in a column: down its gutter, into its left side */
		const side = (ax, ay, bx, by, cy2) => {
			const gx = bx - bw / 2 - gut / 2, r2 = gut / 2;

			return drop(ax, ay, by - r2, gx, cy2) + ` Q${gx} ${by} ${gx + r2} ${by} H${bx - bw / 2}`;
		};
		/* a group box with what is behind it fanned out on its right */
		const fanOut = (g, x, top, n, color) => {
			const gy = top + n * row / 2, hx = x + bw / 2 + fan + hw / 2;
			const gn = box(g.id, x, gy, g.name, '%s • %d'.format(g.note, g.total), color, bw);

			g.hosts.forEach((host, i) => {
				const hy = top + (i + .5) * row;
				const hn = box(host.id, hx, hy, host.name, host.ip || '', lib.css('text'), hw);

				/* a reserved address gets a pin in the box's corner */
				if (host.reserved) {
					const pin = hn.appendChild(svg('circle', { cx: hx + hw / 2 - 8, cy: hy - bh / 2 + 8, r: 3.5, 'class': 'ae-pin' }));

					pin.appendChild(svg('title', {}, _('Reserved address')));
				}

				link(host.id, curve(x + bw / 2, gy, hx - hw / 2, hy), hn, hx, hy + 17,
					{ max: 3, shared: g.wired && !g.uplink && g.total > 1 });
			});

			const more = g.upstream ? _('+%d upstream').format(g.upstream)
				: g.total > g.hosts.length ? _('+%d more').format(g.total - g.hosts.length) : null;

			if (more) {
				const t = nodes.appendChild(svg('text', { x: hx, y: top + (n - .5) * row, 'class': 'ae-rate ae-more', style: 'fill:var(--ae-muted)' }, more));

				t.addEventListener('click', () => { this.sel = g.id; this.drawTopo(); this.paint(); });
			}

			return { gn, gy };
		};

		const wan = this.model.wan, rb = cy + bh / 2, busY = headH + 16;
		const name = document.querySelector('.ae-brand strong')?.textContent || _('Router');

		box('gw', routerX, cy, name, _('router'), UP, bw);

		const net = box('net', netX, cy, _('Internet'), wan ? _('Connected') : _('down', 'link'), wan ? DOWN : ROSE, bw);

		/* drawn from the Internet side, so "down" runs towards the router */
		link('net', wide ? curve(netX + bw / 2, cy, routerX - bw / 2, cy) : curve(netX - bw / 2, cy, routerX + bw / 2, cy), net, netX, cy + 17);

		for (const { g, top: pt, n, x, drop: down, head } of ports) {
			const { gn, gy } = fanOut(g, x, pt, n, lib.css('violet'));

			/* beside the router: out its right side, along a short bus, into the port's left.
			 * In a column: the first straight down into its top, the rest down the gutter */
			const d = down ? (head ? `M${routerX} ${rb} V${gy - bh / 2}` : side(routerX, rb, x, gy, busY))
				: Math.abs(gy - cy) < 1 ? `M${routerX + bw / 2} ${cy} H${x - bw / 2}`
				: `M${routerX + bw / 2} ${cy} H${busX - rad} Q${busX} ${cy} ${busX} ${cy + rad} V${gy - rad} Q${busX} ${gy} ${busX + rad} ${gy} H${x - bw / 2}`;

			link(g.id, d, gn, x, gy + 17);
		}

		for (const { r, x, y, ssids, head } of place) {
			const ry = y + row / 2;
			const rn = box(r.id, x, ry, '%s • %s'.format(r.radio, BANDS[r.band] || 'Wi-Fi'), this.radioNote(r), lib.css('teal'), bw);

			this.radioNotes[r.id] = rn.note;

			/* router -> down -> along the bus -> into the radio's top, or its side when stacked */
			link(r.id, head ? drop(routerX, rb, ry - bh / 2, x, busY) : side(routerX, rb, x, ry, busY), rn, x, ry + 17);

			/* each network straight down the radio's center, behind the ones above it */
			for (const { g, top: st, n } of ssids) {
				const { gn, gy } = fanOut(g, x, st, n, AMBER);

				link(g.id, `M${x} ${ry + bh / 2} V${gy - bh / 2}`, gn, x, gy + 17);
			}
		}

		this.topo.replaceChildren(root);

		/* walk each path once; animating then needs no SVG geometry calls */
		for (const l of this.links) {
			l.len = l.path.getTotalLength();
			l.pts = Array.from({ length: 65 }, (_, i) => l.path.getPointAtLength(l.len * i / 64));
		}
	},

	/* details of whatever is selected on the map */
	inspect(list) {
		const radio = this.radios(list).find((r) => r.id == this.sel);
		const mon = (this.ifaceItems || []).find((x) => x.id == this.sel);

		if (![ 'net', 'gw' ].includes(this.sel) && !radio && !mon && !list.some((g) => g.id == this.sel || g.hosts.some((h) => h.id == this.sel)))
			this.sel = 'net';

		for (const id in this.boxes)
			this.boxes[id].classList.toggle('sel', id == this.sel);

		const { wan, aps } = this.model, id = this.sel;
		const size = (b) => '%1024.1mB'.format(b);
		let title = '', tag = '', color = '', rows = [], href = null, action = '', reserve = null;

		const grp = list.find((g) => g.id == id);
		const owner = list.find((g) => g.hosts.some((h) => h.id == id));
		const host = owner?.hosts.find((h) => h.id == id);

		if (host) {
			const st = host.station;

			title = host.name;
			tag = owner.name;
			rows = [ [ 'IP', host.ip ], [ 'MAC', host.mac.toUpperCase() ] ];

			if (st) {
				const word = st.signal >= -60 ? _('strong') : st.signal >= -70 ? _('fair') : _('weak');

				color = this.signalColor(st.signal);
				rows.push(
					[ _('Signal'), st.noise ? '%d dBm, noise %d (%s)'.format(st.signal, st.noise, word) : '%d dBm (%s)'.format(st.signal, word), color ],
					/* the station's rx is what the router sent it */
					[ _('Down rate'), rateText(st.rx) ],
					[ _('Up rate'), rateText(st.tx) ],
					[ _('Connected'), '%t'.format(st.connected_time || 0) ],
					[ _('Since joining'), '↓ %s  ↑ %s'.format(size(st.tx.bytes), size(st.rx.bytes)) ]);
			}
			else {
				rows.push([ _('Connection'), _('cable, %s').format(owner.note) ],
					[ _('Also seen on'), this.model.table[host.mac]?.also?.join(', ') ]);

				if (owner.total > 1)
					rows.push([ _('Traffic'), _('counted for the whole port (%d devices)').format(owner.total) ]);
			}

			if (host.hostname && hostName(host.hostname) != host.hostname)
				rows.push([ _('Hostname'), host.hostname ]);

			if (host.ip6?.length)
				rows.push([ 'IPv6', host.ip6.join(', ') ]);

			rows.push([ _('Address'), host.reserved ? _('reserved')
				: host.expires > 0 ? _('DHCP, %t left').format(host.expires)
				: host.lease ? _('DHCP') : (host.ip ? _('set on the device') : null) ]);

			if (host.reserved) {
				href = L.url('admin/network/dhcp');
				action = _('Reserved addresses');
			}
			else if (host.lease && host.ip && L.hasViewPermission?.() !== false)
				reserve = host;
			else {
				/* static leases are the first thing on that page */
				href = L.url('admin/network/dhcp');
				action = _('Reserve address');
			}
		}
		else if (radio) {
			const busy = this.airtime(radio);

			title = radio.radio;
			tag = BANDS[radio.band] || 'Wi-Fi';
			const first = radio.aps[0] || {};

			rows = [
				[ _('Channel'), '%s (%s)'.format(radio.channel || '?', radio.htmode || '?') ],
				[ _('Airtime busy'), busy == null ? null : busy + '%' ],
				[ _('Noise'), first.noise ? first.noise + ' dBm' : null ],
				[ _('Tx power'), first.txpower != null ? first.txpower + ' dBm' : null ],
				[ _('Modes'), first.modes ? '802.11' + first.modes : null ],
				[ _('Hardware'), first.hardware ],
				[ _('Networks'), radio.aps.map((a) => a.ssid).join(', ') ],
				[ _('Wi-Fi clients'), String(radio.aps.reduce((n, a) => n + (a.stations || []).length, 0)) ]
			];
			href = L.url('admin/network/wireless');
			action = _('Wireless settings');
		}
		else if (mon) {
			const d = this.model.devs[mon.device] || this.model.devs[mon.devName];
			const iface = mon.iface ? this.model.ifaces.find((i) => i.interface == mon.iface.interface) : null;
			const v4 = iface?.['ipv4-address']?.[0];
			const a6 = iface?.['ipv6-address']?.find((a) => !/^f[cd]/i.test(a.address));

			title = mon.name;
			tag = mon.mwanOff ? _('offline') : mon.kindLabel;
			rows = [
				[ _('Device'), mon.devName && mon.device && mon.devName != mon.device ? '%s → %s'.format(mon.devName, mon.device) : (mon.device || mon.devName) ],
				[ _('Protocol'), iface?.proto ],
				[ 'mwan3', mon.mwanStatus, mon.mwanOff ? AMBER : (mon.mwanStatus == 'online' ? UP : '') ],
				[ 'IP', v4 ? '%s/%d'.format(v4.address, v4.mask) : d?.ipaddrs?.[0]?.address ],
				[ 'IPv6', a6?.address ],
				[ _('Gateway'), iface?.route?.find((r) => r.mask == 0)?.nexthop ],
				[ 'DNS', (iface?.['dns-server'] || []).join(', ') ],
				[ _('Connected'), iface?.up ? '%t'.format(iface.uptime) : null ],
				[ _('Link'), d?.link?.speed > 0 ? (d.link.speed >= 1000 ? d.link.speed / 1000 + ' Gbps' : d.link.speed + ' Mbps') : null ],
				[ _('Total'), d?.stats ? '↓ %s  ↑ %s'.format(size(mon.isUpstream ? d.stats.rx_bytes : d.stats.tx_bytes), size(mon.isUpstream ? d.stats.tx_bytes : d.stats.rx_bytes)) : null ]
			];
			href = L.url('admin/network/network');
			action = _('Interface settings');
		}
		else if (grp) {
			const d = this.model.devs[grp.dev], ap = aps.find((a) => a.dev == grp.dev);

			title = grp.name;
			tag = grp.note;
			rows = [ [ _('Device'), grp.dev ], [ _('Devices on it'), String(grp.total) ] ];

			if (grp.uplink)
				rows.push([ _('Upstream'), _('gateway shown, %d more seen through it').format(grp.upstream) ]);

			if (ap?.channel)
				rows.push([ _('Channel'), '%s (%s)'.format(ap.channel, ap.htmode || '?') ]);

			if (ap)
				rows.push([ _('Security'), ap.security ], [ 'BSSID', ap.bssid ], [ _('Mode'), ap.mode ], [ _('Radio'), ap.radio ]);

			if (d?.stats)
				rows.push([ _('Total'), '↓ %s  ↑ %s'.format(size(d.stats.tx_bytes), size(d.stats.rx_bytes)) ]);

			for (const h of (grp.all || grp.hosts))
				rows.push([ h.name, (h.ip || h.mac.toUpperCase()) + (h.reserved ? ' • ' + _('reserved') : '') ]);

			href = L.url(grp.wired ? 'admin/network/network' : 'admin/network/wireless');
			action = grp.wired ? _('Interface settings') : _('Wireless settings');
		}
		else {
			const lan = this.model.ifaces.find((i) => i.interface == 'lan');
			const v4 = (i) => i?.['ipv4-address']?.[0]?.address;
			const wanName = this.wanDev(wan, this.model.devs);
			const d = this.model.devs[wanName] || this.model.devs[wan?.l3_device];
			const w6 = this.findWan(this.model.ifaces, this.model.devs, this.model.mwan3, '::') || this.model.ifaces.find((i) => i.interface == 'wan6');
			const a6 = w6?.['ipv6-address']?.find((a) => !/^f[cd]/i.test(a.address)), p6 = w6?.['ipv6-prefix']?.[0];

			title = id == 'gw' ? (document.querySelector('.ae-brand strong')?.textContent || _('Router')) : _('Internet');
			tag = id == 'gw' ? _('router') : (wan ? wan.interface : _('down', 'link'));
			rows = id == 'gw'
				? [ [ _('LAN address'), v4(lan) ], [ _('Wi-Fi clients'), String(aps.reduce((n, a) => n + a.stations.length, 0)) ], [ _('Speed shown'), _('Internet traffic') ] ]
				: [ [ _('Public IP'), v4(wan) ], [ 'IPv6', a6?.address ], [ _('IPv6 prefix'), p6 ? p6.address + '/' + p6.mask : null ], [ _('Gateway'), wan?.route?.find((r) => r.mask == 0)?.nexthop ], [ 'DNS', (wan?.['dns-server'] || []).join(', ') ],
					[ _('Connected'), wan ? '%t'.format(wan.uptime) : null ],
					[ _('Link'), d?.link?.speed > 0 ? (d.link.speed >= 1000 ? d.link.speed / 1000 + ' Gbps' : d.link.speed + ' Mbps') : null ],
					[ _('Total'), d?.stats ? '↓ %s  ↑ %s'.format(size(d.stats.rx_bytes), size(d.stats.tx_bytes)) : null ] ];
			if (id == 'gw')
				rows.push(...this.leaseRows(list));
			else
				rows.push(...(this.vpnList || []).map((t) => [ 'VPN', t.name + ' • ' + this.vpnState(t).word, this.vpnState(t).color ]));

			href = L.url(id == 'gw' ? 'admin/system/system' : 'admin/network/network');
			action = id == 'gw' ? _('System settings') : _('Interface settings');
		}

		/* the Internet tile is gauge plus facts; other items add their history */
		this.miniBox.hidden = (id == 'net' || id == 'gw');
		this.head.replaceChildren(E('strong', {}, [ title ]), E('span', { 'class': 'ae-tag' }, [ tag ]));
		this.info.replaceChildren(
			E('dl', {}, rows.filter((r) => r[1]).map((r) => [
				E('dt', {}, [ r[0] ]), E('dd', r[2] ? { 'style': 'color:' + r[2] } : {}, [ r[1] ])
			]).flat()),
			...(href ? [ E('a', { 'href': href }, [ action + ' ›' ]) ] : []),
			...(reserve ? [ E('div', { 'class': 'ae-inspect-act' }, [
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'title': _('Keep %s for this device').format(reserve.ip),
					'click': (ev) => this.reserve(reserve, ev)
				}, [ _('Reserve %s').format(reserve.ip) ])
			]) ] : []));
	},

	/* DHCP leases in all, then any lease whose device is not on the map */
	leaseRows(list) {
		const { leases, leases6 } = this.model;
		const seen = new Set(list.flatMap((g) => (g.all || g.hosts).map((h) => h.mac)));
		const off = leases.filter((l) => !seen.has((l.macaddr || '').toLowerCase()));

		return [
			[ _('DHCP leases'), leases6.length ? _('%d IPv4, %d IPv6').format(leases.length, leases6.length) : String(leases.length) ],
			...(off.length ? [ [ _('Not on the map'), String(off.length) ] ] : []),
			...off.map((l) => [ hostName(l.hostname) || l.macaddr, l.ipaddr + (l.expires > 0 ? ' • ' + '%t'.format(l.expires) : '') ])
		];
	},

	/* the same as LuCI's lease table: stage a DHCP host, then show the
	 * pending changes so it is saved with Save & Apply */
	reserve(host, ev) {
		ev.currentTarget.classList.add('spinning');
		ev.currentTarget.disabled = true;
		ev.currentTarget.blur();

		const cfg = uci.add('dhcp', 'host');

		if (host.hostname)
			uci.set('dhcp', cfg, 'name', host.hostname);

		uci.set('dhcp', cfg, 'ip', host.ip);
		uci.set('dhcp', cfg, 'mac', [ host.mac.toLowerCase() ]);

		return uci.save()
			.then(() => ui.changes.init())
			.then(() => ui.changes.displayChanges())
			.then(() => {
				const k = this.model.known[host.mac] ||= {};

				k.reserved = host.ip;
				this.topoKey = null;
				this.drawTopo();
			})
			.catch((e) => ui.addNotification(null, E('p', [ _('Could not reserve the address: %s').format(e.message) ]), 'danger'));
	},

	/* dots per direction and their speed follow the measured rate */
	animate(t) {
		requestAnimationFrame((n) => this.animate(n));

		const dt = Math.min(100, t - (this.last || t));

		if (this.motion)
			this.paint();

		this.blink(dt / 1000);

		this.last = t;

		for (const l of this.links) {
			for (const [ flow, color, dir ] of [ [ l.down, DOWN, 1 ], [ l.up, UP, -1 ] ]) {
				const level = flow.bits < 500 ? 0 : Math.min(1, Math.log10(flow.bits / 500) / 6);
				const want = (!this.motion || !level) ? 0 : 1 + Math.round(level * l.max);

				while (flow.dots.length < want)
					flow.dots.push(this.dots.appendChild(svg('circle', { r: 2.8, fill: color, 'class': 'ae-dot' })));

				while (flow.dots.length > want)
					flow.dots.pop().remove();

				if (!want)
					continue;

				flow.pos = (flow.pos + dt * (45 + level * 190) / 1000 / l.len) % 1;

				flow.dots.forEach((dot, i) => {
					const p = (flow.pos + i / want) % 1, q = (dir > 0 ? p : 1 - p) * 64;
					const k = Math.min(63, Math.floor(q)), a = l.pts[k], b = l.pts[k + 1];

					const dx = b.x - a.x, dy = b.y - a.y, o = dir * 2.5 / (Math.hypot(dx, dy) || 1);

					/* the two directions ride either side of the wire */
					dot.setAttribute('cx', (a.x + dx * (q - k) + dy * o).toFixed(1));
					dot.setAttribute('cy', (a.y + dy * (q - k) - dx * o).toFixed(1));
				});
			}
		}
	}
});
