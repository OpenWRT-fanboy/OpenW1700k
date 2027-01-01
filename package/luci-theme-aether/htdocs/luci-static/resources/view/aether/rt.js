'use strict';
'require view';
'require fs';
'require poll';
'require rpc';
'require aether-lib as lib';

/* Aether theme: Status -> Realtime Graphs. One view, five pages. With any
 * other theme active the stock page is loaded instead. */

const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });
const callSurvey = rpc.declare({ object: 'iwinfo', method: 'survey', params: [ 'device' ], expect: { results: [] } });
const callConntrack = rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });
const callLookup = rpc.declare({ object: 'network.rrdns', method: 'lookup', params: [ 'addrs', 'timeout', 'limit' ], expect: { '': {} } });
const callSensors = rpc.declare({ object: 'luci.aether', method: 'sensors', expect: { sensors: [] } });

const safe = (p, d) => L.resolveDefault(p, d);
const now = () => performance.now() / 1000;
const rgb = (c) => 'color:' + lib.css(c);

function canvas(label) {
	return E('canvas', {
		'role': 'img', 'aria-label': label,
		'style': 'position:absolute;inset:0;width:100%;height:100%'
	});
}

function stat(title) {
	const val = E('div', { 'class': 'ae-val' }, [ '–' ]), sub = E('div', { 'class': 'ae-sub' }, [ '\u00a0' ]), bar = E('i');

	return {
		node: E('div', { 'class': 'ae-card' }, [
			E('div', { 'class': 'ae-label' }, [ E('span', {}, [ title ]) ]), val, sub, E('div', { 'class': 'ae-bar' }, [ bar ])
		]),
		set(value, subtitle, pct, color) {
			val.textContent = value;
			sub.textContent = subtitle || '\u00a0';
			bar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
			bar.style.background = color ? lib.css(color) : '';
		}
	};
}

function card(title, extra, body) {
	return E('div', { 'class': 'ae-card' }, [ E('div', { 'class': 'ae-label' }, [ E('span', {}, [ title ]), ...extra ]), ...body ]);
}

const help = (...a) => lib.help(...a), row = (...a) => lib.row(...a), accessPoints = (...a) => lib.accessPoints(...a);

function box(node) {
	return E('div', { 'class': 'ae-big', 'style': 'position:relative;min-height:260px' }, [ node ]);
}

function table(heads, rows, empty) {
	return E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, heads.map((h) => E('th', { 'class': 'th' }, [ h ]))),
		...(rows.length ? rows.map((cells) => E('tr', { 'class': 'tr' }, cells.map((c, i) =>
			E('td', { 'class': 'td mono', 'data-title': heads[i] }, [ c ])))) : [
			E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, [ E('em', {}, [ empty ]) ]) ])
		])
	]);
}

/* counters of one device as seen from the user's side: rx = towards them */
function flow(a, b, dt, wan) {
	const rx = Math.max(0, b.rx_bytes - a.rx_bytes) * 8 / dt, tx = Math.max(0, b.tx_bytes - a.tx_bytes) * 8 / dt;

	return wan ? { rx, tx } : { rx: tx, tx: rx };
}

function findWan(ifaces, devs) {
	return lib.findWan(ifaces, devs);
}

/* ---- the pages ----
 * each returns { nodes, scale(), lanes(), every: [ [ fn, seconds ] ], lag, window, margin } */

const pages = {
	load() {
		const hists = {}, colors = lib.PALETTE;
		const total = stat(_('CPU now')), l1 = stat(_('Load, 1 minute')), l5 = stat(_('Load, 5 minutes')), l15 = stat(_('Load, 15 minutes'));
		const rows = E('div', { 'class': 'ae-rows' });
		let prev = null, cores = 1;

		const sample = async () => {
			const text = await safe(fs.read('/proc/stat'), ''), t = now(), cur = {};

			for (const line of text.split('\n')) {
				const m = line.match(/^(cpu\d*)\s+(.*)$/);

				if (m)
					cur[m[1]] = m[2].trim().split(/\s+/).map(Number);
			}

			const names = Object.keys(cur).filter((n) => n != 'cpu').sort(L.naturalCompare);

			cores = Math.max(1, names.length);

			if (prev) {
				const use = {};

				for (const n in cur) {
					const d = cur[n].map((v, i) => Math.max(0, v - (prev[n]?.[i] ?? v)));
					const sum = d.slice(0, 8).reduce((a, b) => a + b, 0) || 1;
					const pc = (...i) => i.reduce((a, k) => a + (d[k] || 0), 0) / sum * 100;

					use[n] = { apps: pc(0, 1), system: pc(2, 7), net: pc(5, 6), all: 100 - pc(3, 4) };
					lib.push(hists[n] ||= [], { t, v: use[n].all }, 60);
				}

				if (use.cpu)
					total.set(use.cpu.all.toFixed(0) + '%', N_(cores, '%d core', '%d cores').format(cores), use.cpu.all);

				rows.replaceChildren(...names.map((n, i) => row(_('Core %d').format(i + 1), [
					[ use[n].apps, 'cyan' ], [ use[n].system, 'violet' ], [ use[n].net, 'amber' ]
				], use[n].all.toFixed(0) + '%')));
			}

			prev = cur;
		};
		const slow = async () => {
			const info = await safe(callInfo(), {});

			[ l1, l5, l15 ].forEach((c, i) => {
				const v = (info.load?.[i] || 0) / 65535;
				c.set(v.toFixed(2), v < cores ? _('of %d before work queues up').format(cores) : _('more work than cores'), v / cores * 100, v < cores ? null : 'rose');
			});
		};

		return {
			title: _('CPU cores'), window: 60,
			cards: [ total, l1, l5, l15 ],
			scale: () => lib.linear(0, 100, [ [ 25, '25%' ], [ 50, '50%' ], [ 75, '75%' ], [ 100, '100%' ] ]),
			lanes: () => Object.keys(hists).filter((n) => n != 'cpu').sort(L.naturalCompare).slice(0, 8)
				.map((n, i) => ({ key: 'v', rgb: colors[i % 8], label: _('Core %d').format(i + 1), hist: hists[n] })),
			format: (v) => v.toFixed(0) + '%',
			below: [ card(_('What each core is busy with'), [ E('span', { 'class': 'ae-peaks ae-tag' }, [
				E('span', { 'style': rgb('cyan') }, [ _('apps') ]), E('span', { 'style': rgb('violet') }, [ _('system') ]),
				E('span', { 'style': rgb('amber') }, [ _('moving packets') ]) ]) ], [ rows ]) ],
			every: [ [ sample, 1 ], [ slow, 3 ] ]
		};
	},

	bandwidth() {
		const hists = {}, links = E('div', { 'class': 'ae-rows' });
		const down = stat(_('Download now')), up = stat(_('Upload now')), peak = stat(_('Peak, last minute')), sum = stat(_('Since start'));
		let sel = lib.load('link', 'net'), items = [], prev = null, ifaces = [], wan = null, wifi = {}, top = 1e9, shown = '';

		const mark = () => Array.from(links.children).forEach((b, n) =>
			b.setAttribute('aria-pressed', items[n]?.id == sel ? 'true' : 'false'));

		const slow = async () => {
			const [ ifs, w ] = await Promise.all([ safe(callIfaces(), []), safe(callWireless(), {}) ]);

			ifaces = ifs;
			wan = findWan(ifaces, prev?.devs);
			wifi = w;
		};
		const sample = async () => {
			const devs = await safe(callDevices(), null), t = now();

			if (!devs)
				return;

			if (!ifaces.length && !items.length)
				await slow();

			wan = findWan(ifaces, devs);

			const aps = accessPoints(wifi).filter((a) => devs[a.dev]), parents = Object.values(devs).map((d) => d.parent);
			const wanName = lib.wanDev(wan, devs);
			const speed = devs[wanName]?.link?.speed;

			top = (speed > 0 ? speed : 1000) * 1e6;
			items = [
				...(wan && devs[wanName] ? [ { id: 'net', name: _('Internet'), dev: wanName, wan: true } ] : []),
				...aps.map((a) => ({ id: a.dev, name: a.ssid, dev: a.dev })),
				...Object.values(devs).filter((d) => !d.wireless && d.master && d.link?.carrier && d.name != wan?.l3_device && d.name != wanName && !parents.includes(d.name))
					.sort((a, b) => L.naturalCompare(a.name, b.name)).map((d) => ({ id: d.name, name: d.name.replace(/^lan(\d+)$/, 'LAN $1'), dev: d.name })),
				...Object.values(devs).filter((d) => d.devtype == 'bridge').map((d) => ({ id: d.name, name: _('All of %s').format(d.name), dev: d.name }))
			];

			if (!items.some((i) => i.id == sel))
				sel = items[0]?.id;

			const dt = prev ? t - prev.t : 0;

			if (prev && dt > .2)
				for (const i of items)
					if (prev.devs[i.dev]?.stats)
						lib.push(hists[i.id] ||= [], Object.assign({ t }, flow(prev.devs[i.dev].stats, devs[i.dev].stats, dt, i.wan)), 60);

			if (!prev || dt > .2)
				prev = { t, devs };

			const f = lib.bits(top).f;

			/* rebuilt only when a link comes or goes, so a click is never lost */
			const ids = items.map((i) => i.id).join();

			if (ids != shown) {
				shown = ids;
				links.replaceChildren(...items.map((i) => row(i.name, [ [ 0, i.wan ? lib.UP : lib.DOWN ] ], '', () => {
					sel = i.id;
					lib.store('link', sel);
					mark();
					document.dispatchEvent(new CustomEvent('aether-pick'));
				})));
			}

			items.forEach((i, n) => {
				const h = hists[i.id]?.slice(-1)[0] || { rx: 0, tx: 0 }, el = links.children[n];

				el.querySelector('i').style.width = (f(Math.max(h.rx, h.tx)) * 100).toFixed(1) + '%';
				el.querySelector('em').textContent = '↓ %s  ↑ %s'.format(lib.rate(h.rx), lib.rate(h.tx));
			});
			mark();

			const it = items.find((i) => i.id == sel), h = hists[sel] || [], last = h[h.length - 1], s = devs[it?.dev]?.stats;

			if (last) {
				const px = Math.max(...h.map((x) => x.rx)), pu = Math.max(...h.map((x) => x.tx));

				down.set(lib.rate(last.rx), it.name, f(last.rx) * 100, lib.DOWN);
				up.set(lib.rate(last.tx), it.name, f(last.tx) * 100, lib.UP);
				peak.set(lib.rate(Math.max(px, pu)), '↓ %s  ↑ %s'.format(lib.rate(px), lib.rate(pu)), f(Math.max(px, pu)) * 100, 'violet');
			}

			if (s) {
				const a = it.wan ? s.rx_bytes : s.tx_bytes, b = it.wan ? s.tx_bytes : s.rx_bytes;
				sum.set('%1024.1mB'.format(a + b), '↓ %1024.1mB  ↑ %1024.1mB'.format(a, b), a / ((a + b) || 1) * 100, lib.DOWN);
			}
		};

		return {
			title: _('Live traffic'), window: 60,
			cards: [ down, up, peak, sum ],
			scale: () => lib.bits(top),
			lanes: () => [ { key: 'rx', rgb: lib.DOWN, label: (items.find((i) => i.id == sel)?.name || '') + ' ↓', hist: hists[sel] || [] }, { key: 'tx', rgb: lib.UP, label: '↑', hist: hists[sel] || [] } ],
			format: (v) => lib.rate(v),
			below: [ card(_('Every link'), [ E('span', { 'class': 'ae-tag' }, [ _('click one to graph it') ]) ], [ links ]) ],
			every: [ [ sample, 1 ], [ slow, 10 ] ]
		};
	},

	wireless() {
		const hists = {}, air = {}, color = {}, cards = E('div', { 'class': 'ae-cards' }), list = E('div', { 'class': 'ae-scroll' });
		let aps = [], names = {}, prev = null;

		const slow = async () => {
			const [ wifi, hints ] = await Promise.all([ safe(callWireless(), {}), safe(callHints(), {}) ]);

			aps = accessPoints(wifi);

			for (const mac in hints)
				names[mac.toLowerCase()] = (hints[mac].name || '').replace(/\..*$/, '') || hints[mac].ipaddrs?.[0];

			await Promise.all(aps.map(async (ap) => {
				const c = (await safe(callSurvey(ap.dev), [])).find((x) => x.mhz == ap.mhz), old = air[ap.dev];

				if (c?.active_time)
					air[ap.dev] = {
						a: c.active_time, b: c.busy_time,
						pct: old && c.active_time > old.a ? Math.max(0, Math.min(100, 100 * (c.busy_time - old.b) / (c.active_time - old.a))) : old?.pct
					};
			}));
		};
		const sample = async () => {
			if (!aps.length)
				await slow();

			const got = await Promise.all(aps.map((ap) => safe(callAssoc(ap.dev), []))), t = now(), cur = {}, rows = [];

			aps.forEach((ap, i) => got[i].forEach((st) => {
				const mac = st.mac.toLowerCase(), old = prev?.st[mac], dt = prev ? t - prev.t : 0;

				cur[mac] = st;
				color[mac] ||= lib.PALETTE[Object.keys(color).length % 8];
				lib.push(hists[mac] ||= [], { t, v: st.signal }, 60);

				const r = old && dt > .2 ? [ st.tx.bytes - old.tx.bytes, st.rx.bytes - old.rx.bytes ].map((b) => lib.rate(Math.max(0, b) * 8 / dt)) : [ '–', '–' ];

				rows.push([
					E('span', { 'style': rgb(color[mac]) }, [ names[mac] || st.mac ]), ap.ssid,
					E('span', { 'style': rgb(lib.signal(st.signal)) }, [ '%d dBm, %s'.format(st.signal, st.signal >= -60 ? _('strong') : st.signal >= -70 ? _('fair') : _('weak')) ]),
					st.noise ? '%d dB'.format(st.signal - st.noise) : '–',
					'↓ %d / ↑ %d Mbit/s'.format((st.tx.rate || 0) / 1000, (st.rx.rate || 0) / 1000),
					'↓ %s  ↑ %s'.format(r[0], r[1])
				]);
			}));

			for (const mac in hists)
				if (!cur[mac] && hists[mac].slice(-1)[0].t < t - 5)
					delete hists[mac];

			prev = { t, st: cur };
			list.replaceChildren(table([ _('Device'), _('Network'), _('Signal'), _('Above noise'), _('Link rate'), _('Traffic now') ], rows, _('No devices on Wi-Fi')));

			/* one pair per radio: its networks share the channel and the airtime */
			const radios = {};

			aps.forEach((ap, i) => (radios[ap.radio] ||= []).push({ ap, n: got[i].length }));

			cards.replaceChildren(...Object.values(radios).flatMap((nets) => {
				const ap = nets[0].ap, band = lib.BANDS[ap.band] || ap.ssid, count = nets.reduce((sum, x) => sum + x.n, 0);
				const a = stat(band), b = stat(_('%s airtime').format(band)), pct = nets.map((x) => air[x.ap.dev]?.pct).find((v) => v != null);

				a.set(N_(count, '%d device', '%d devices').format(count),
					_('ch %s • %s MHz • %s').format(ap.channel || '?', (ap.htmode || '').replace(/\D/g, '') || '20',
						nets.length > 1 ? nets.map((x) => '%s (%d)'.format(x.ap.ssid, x.n)).join(', ') : ap.ssid), 100, lib.BAND_RGB[ap.band]);
				b.set(pct == null ? '–' : _('%d%% busy').format(pct), pct == null ? _('measuring') : pct < 30 ? _('clear', 'airtime') : pct < 60 ? _('moderate, neighbours count too') : _('crowded, neighbours count too'), pct,
					pct < 30 ? lib.UP : pct < 60 ? 'amber' : 'rose');

				return [ a.node, b.node ];
			}));
		};

		return {
			title: _('Signal of each device'), window: 60, top: cards,
			extra: () => help(_('About signal and airtime'), [
				[ _('Signal'), _('Closer to zero is stronger. Above -60 dBm is strong, -60 to -70 is fair, and below -70 a device may slow down or drop.') ],
				[ _('Above noise'), _('How far the signal stands out from the background. 25 dB or more is comfortable.') ],
				[ _('Airtime'), _('How much of the time the channel is in use by anyone, neighbours included. Wi-Fi takes turns, so a busy channel is slow even with a strong signal.') ]
			]),
			scale: () => lib.linear(-90, -30, [ [ -80, '-80' ], [ -70, '-70' ], [ -60, '-60' ], [ -50, '-50' ], [ -40, '-40' ] ]),
			/* strongest at the back, so a weak one in front hides nothing */
			lanes: () => Object.keys(hists).sort((a, b) => hists[b].slice(-1)[0].v - hists[a].slice(-1)[0].v).slice(0, 8)
				.map((m) => ({ key: 'v', rgb: color[m], label: names[m] || m, hist: hists[m] })),
			format: (v) => v.toFixed(0) + ' dBm',
			below: [
				card(_('Devices'), [], [ list ])
			],
			every: [ [ sample, 1 ], [ slow, 5 ] ]
		};
	},

	connections() {
		const hist = [], busy = E('div', { 'class': 'ae-rows' }), list = E('div', { 'class': 'ae-scroll' });
		const all = stat(_('Active Connections')), tcp = stat('TCP'), udp = stat('UDP'), other = stat(_('Other'));
		const find = E('input', { 'type': 'text', 'placeholder': _('Filter by address, name or port'), 'aria-label': _('Filter connections'), 'input': () => show() });
		const names = {}, dns = {};
		let conns = [], wantNames = false, asking = false;

		const nameOf = (ip) => names[ip] || (wantNames && dns[ip]) || ip;
		const labelOf = (ip) => wantNames ? (names[ip] || dns[ip] || ip) : ip;
		const show = () => {
			const words = find.value.toLowerCase().split(/\s+/).filter((w) => w);
			const rows = conns.map((c) => [
				'%s %s'.format((c.layer4 || '?').toUpperCase(), c.layer3 == 'ipv6' ? 'v6' : 'v4'),
				labelOf(c.src) + (c.sport ? ' : ' + c.sport : ''), labelOf(c.dst) + (c.dport ? ' : ' + c.dport : ''),
				'%1024.1mB'.format(c.bytes || 0), c
			]).filter((r) => words.every((w) => (r.slice(0, 3).join(' ') + ' ' + r[4].src + ' ' + r[4].dst + ' ' + (names[r[4].src] || '') + ' ' + (names[r[4].dst] || '')).toLowerCase().includes(w)));

			list.replaceChildren(table([ _('Type'), _('From'), _('To'), _('Moved') ], rows.slice(0, 100).map((r) => r.slice(0, 4)), _('Nothing matches')),
				E('div', { 'class': 'ae-sub' }, [ rows.length > 100 ? _('Showing the 100 largest of %d').format(rows.length) : N_(rows.length, '%d connection', '%d connections').format(rows.length) ]));
		};
		const lookup = async () => {
			if (!wantNames || asking)
				return;

			const todo = [ ...new Set(conns.slice(0, 100).flatMap((c) => [ c.src, c.dst ])) ].filter((ip) => !names[ip] && !(ip in dns)).slice(0, 100);

			if (!todo.length)
				return;

			asking = true;

			const got = await safe(callLookup(todo, 4000, 100), {});

			todo.forEach((ip) => { dns[ip] = got[ip] || null; });
			asking = false;
			show();
		};
		const slow = async () => {
			const hints = await safe(callHints(), {});

			for (const mac in hints)
				for (const ip of [ ...(hints[mac].ipaddrs || []), ...(hints[mac].ip6addrs || []) ])
					if (hints[mac].name)
						names[ip] = hints[mac].name.replace(/\..*$/, '');
		};
		const sample = async () => {
			const [ got, count, max ] = await Promise.all([
				safe(callConntrack(), []), safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_count'), ''), safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_max'), '')
			]);
			const n = { tcp: 0, udp: 0, other: 0 }, per = new Map();

			conns = got.sort((a, b) => b.bytes - a.bytes);

			for (const c of conns) {
				n[c.layer4 == 'tcp' || c.layer4 == 'udp' ? c.layer4 : 'other']++;
				per.set(nameOf(c.src), (per.get(nameOf(c.src)) || 0) + 1);
			}

			lib.push(hist, Object.assign({ t: now() }, n), 90);
			all.set((+count || conns.length).toLocaleString(), +max ? _('limit %s').format((+max).toLocaleString()) : '', +max ? count / max * 100 : 0, 'violet');
			tcp.set(String(n.tcp), _('web, downloads, apps'), n.tcp / (conns.length || 1) * 100, lib.DOWN);
			udp.set(String(n.udp), _('video calls, streaming, DNS'), n.udp / (conns.length || 1) * 100, lib.UP);
			other.set(String(n.other), _('ping and the rest'), n.other / (conns.length || 1) * 100, 'amber');

			const best = [ ...per ].sort((a, b) => b[1] - a[1]).slice(0, 8);

			busy.replaceChildren(...best.map(([ who, c ]) => row(who, [ [ c / best[0][1] * 100, 'violet' ] ], String(c))));
			show();
			lookup();
		};

		return {
			title: _('Open connections'), window: 90, lag: 3.6,
			cards: [ all, tcp, udp, other ],
			scale: () => lib.counts(9999),
			lanes: () => [ { key: 'tcp', rgb: lib.DOWN, label: 'TCP', hist }, { key: 'udp', rgb: lib.UP, label: 'UDP', hist }, { key: 'other', rgb: 'amber', label: _('Other'), hist } ],
			format: (v) => v.toFixed(0),
			below: [
				card(_('Most connections'), [ E('span', { 'class': 'ae-tag' }, [ _('who opened them') ]) ], [ busy ]),
				card(_('All connections'), [ E('span', { 'class': 'ae-tools' }, [ find, lib.choice([ [ 'ip', _('Addresses') ], [ 'dns', _('Names') ] ], 'ip', (id) => {
					wantNames = (id == 'dns');
					show();
					lookup();
				}) ]) ], [ list ])
			],
			every: [ [ sample, 3 ], [ slow, 30 ] ]
		};
	},

	temperature() {
		const hists = {}, range = {};
		let sensors = [], wifi = null, order = [];

		const sample = async () => {
			wifi ||= await safe(callWireless(), {});
			sensors = (await safe(callSensors(), [])).map((s) => Object.assign(s, { name: lib.sensorName(s, wifi) }));

			for (const s of sensors) {
				const r = range[s.id] ||= [ s.temp, s.temp ];

				r[0] = Math.min(r[0], s.temp);
				r[1] = Math.max(r[1], s.temp);
				lib.push(hists[s.id] ||= [], { t: now(), v: s.temp }, 180);
			}

			/* hottest at the back, decided once so ribbons never trade places */
			if (order.length != sensors.length)
				order = sensors.slice().sort((a, b) => b.temp - a.temp).map((s) => s.id);
		};
		const short = (c) => lib.temp(c).replace(/ .*$/, '°');

		return {
			title: _('Temperatures, last 3 minutes'), window: 180, lag: 2.6, margin: 258,
			extra: (redraw) => lib.unitSwitch(redraw),
			scale: () => lib.linear(25, 100, lib.fahrenheit()
				? [ 100, 125, 150, 175, 200 ].map((f) => [ (f - 32) / 1.8, f + '°' ])
				: [ 40, 60, 80, 100 ].map((c) => [ c, c + '°' ])),
			lanes: () => order.slice(0, 8).map((id) => sensors.find((s) => s.id == id)).filter((s) => s).map((s) => ({
				key: 'v', label: s.name, hist: hists[s.id], heat: (c) => lib.heat(c, s),
				tag: (v) => [ s.name, lib.temp(v), lib.zone(v, s).word + ' • ' + _('low %s high %s').format(short(range[s.id][0]), short(range[s.id][1])) ]
			})),
			/* on a phone the tags move above the graph */
			format: (v, l) => l.tag(v).slice(1).join('  '),
			below: [],
			every: [ [ sample, 2 ] ]
		};
	}
};

return view.extend({
	__init__() {
		const name = L.env.dispatchpath[3] || 'load';

		if (/\/aether$/.test(L.env.media) && pages[name]) {
			this.page = pages[name]();
			return this.super('__init__', []);
		}

		return L.require('view.status.' + name).catch((err) => L.error(err));
	},

	render() {
		const p = this.page, big = canvas(p.title), legend = E('div', { 'class': 'ae-legend' });
		let motion = true, read = 0, held = 0;

		const clock = () => now() - (p.lag || 1.25);

		const pause = E('button', {
			'type': 'button', 'class': 'ae-motion',
			'click': () => {
				/* holds the picture at this moment; readings go on behind it */
				held = clock();
				motion = !motion;
				lib.keep = motion ? 0 : 600;
				pause.textContent = motion ? _('Pause') : _('Play');
			}
		}, [ _('Pause') ]);

		const draw = () => {
			const t = motion ? clock() : held, lanes = p.lanes();

			const wide = big.clientWidth >= 620;

			lib.stream(big, lanes, t, { scale: p.scale(), motion, window: p.window, margin: wide ? p.margin : 0 });

			if (!motion || Math.abs(t - read) > .1) {
				read = t;
				legend.replaceChildren(...((wide && p.margin) ? [] : lanes.filter((l) => l.hist.length).map((l) => {
					const v = lib.at(l.key, t, (x) => x, l.hist);

					return E('span', { 'style': rgb(l.heat ? l.heat(v) : l.rgb) }, [ l.label + ' ' + p.format(v, l) ]);
				})));
			}
		};
		const frame = () => {
			requestAnimationFrame(frame);

			if (motion)
				draw();
		};

		/* LuCI's poller may not call a slow task until its interval comes
		 * round, so start every page with one full read */
		p.every.slice().reverse().reduce((q, [ fn ]) => q.then(fn), Promise.resolve()).catch((err) => console.error('aether', err));

		for (const [ fn, seconds ] of p.every)
			poll.add(fn, seconds);

		requestAnimationFrame(frame);
		document.addEventListener('aether-mode', draw);
		document.addEventListener('aether-pick', draw);
		new ResizeObserver(draw).observe(big);

		const stream = card(p.title, [ ...(p.extra ? [ p.extra(draw) ] : []), pause ], [ legend, box(big) ]);

		return E('div', { 'class': 'ae-rt' }, [
			...(p.top ? [ p.top ] : p.cards ? [ E('div', { 'class': 'ae-cards' }, p.cards.map((c) => c.node)) ] : []),
			stream,
			...p.below
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
