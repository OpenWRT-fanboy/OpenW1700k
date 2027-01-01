'use strict';
'require baseclass';

/* Aether theme: drawing, scales and preferences shared by the Overview and
 * the Realtime Graphs pages. */

const WINDOW = 45;
const DOWN = 'cyan', UP = 'green';
const ROOT = document.documentElement;

/* Colours go by name. The values live in aether.css, one set for dark and one
 * for light: css() is for elements and follows the mode by itself, rgb() is
 * for canvases, which need the numbers. Both pass a ready "r,g,b" through. */
const tones = {};
let mode = null;

function rgb(name) {
	if (name.includes(','))
		return name;

	if (mode != ROOT.getAttribute('data-darkmode')) {
		mode = ROOT.getAttribute('data-darkmode');

		for (const k in tones)
			delete tones[k];
	}

	if (!tones[name])
		tones[name] = getComputedStyle(ROOT).getPropertyValue('--ae-' + name + '-rgb').trim();

	return tones[name] || '148,163,184';
}

function css(name) {
	return name.includes(',') ? 'rgb(' + name + ')' : 'rgb(var(--ae-' + name + '-rgb))';
}

function load(key, fallback) {
	try { return localStorage.getItem('aether.' + key) ?? fallback; }
	catch (e) { return fallback; }
}

function store(key, value) {
	try { localStorage.setItem('aether.' + key, value); }
	catch (e) { /* storage unavailable: applies to this page only */ }
}

/* where a sensor turns red (its hot point) and amber (20 degrees below) */
function bandsOf(s) {
	const hot = s?.hot || (s?.limit ? s.limit - 10 : 95);

	return { hot, warm: hot - 20 };
}

return baseclass.extend({
	bands: bandsOf,

	/* normal, warm or hot for this sensor's own chip */
	zone(c, s) {
		const b = bandsOf(s);

		return c >= b.hot ? { word: _('hot'), key: 'rose' }
			: c >= b.warm ? { word: _('warm'), key: 'amber' }
			: { word: _('normal'), key: 'green' };
	},

	WINDOW, DOWN, UP,
	BANDS: { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz' },
	BAND_RGB: { '2g': 'amber', '5g': 'cyan', '6g': 'violet' },
	PALETTE: [ 'cyan', 'green', 'amber', 'violet', 'rose', 'teal', 'pink', 'lime' ],

	load, store, rgb, css,

	/* a small "i" that shows its notes on hover, and stays open when clicked */
	help(label, notes) {
		const btn = E('button', {
			'type': 'button', 'aria-label': label, 'aria-expanded': 'false',
			'click': (ev) => {
				const on = btn.getAttribute('aria-expanded') != 'true';

				ev.stopPropagation();
				btn.setAttribute('aria-expanded', on ? 'true' : 'false');

				if (!on)
					btn.blur();
			}
		}, [ 'i' ]);
		const shut = () => btn.setAttribute('aria-expanded', 'false');

		document.addEventListener('click', shut);
		document.addEventListener('keydown', (ev) => { if (ev.key == 'Escape') shut(); });

		return E('span', { 'class': 'ae-help' }, [ btn, E('div', { 'role': 'note', 'click': (ev) => ev.stopPropagation() },
			notes.flatMap(([ head, text ]) => [ E('strong', {}, [ head ]), E('p', {}, Array.isArray(text) ? text : [ text ]) ])) ]);
	},

	/* a labelled bar; parts are [ percent, colour name ] */
	row(name, parts, text, pick) {
		return E(pick ? 'button' : 'div', pick ? { 'type': 'button', 'click': pick } : {}, [
			E('span', {}, [ name ]),
			E('div', { 'class': 'ae-bar' }, parts.map((p) => E('i', { 'style': 'width:%.1f%%;background:%s'.format(p[0], css(p[1])) }))),
			E('em', {}, [ text ])
		]);
	},

	/* every Wi-Fi network the router runs */
	accessPoints(wifi) {
		const out = [];

		for (const r in wifi)
			for (const i of (wifi[r].interfaces || []))
				if (i.ifname)
					out.push({
						radio: r, dev: i.ifname, band: wifi[r].config?.band, ssid: i.config?.ssid || i.ifname,
						mhz: i.iwinfo?.frequency, channel: wifi[r].iwinfo?.channel, htmode: wifi[r].config?.htmode, noise: i.iwinfo?.noise
					});

		return out;
	},

	/* Underlying physical port for a WAN interface (e.g. sfp1.200 -> sfp1,
	 * pppoe-wan -> sfp1.200 -> sfp1). Hardware flow offloading (PPE) updates
	 * counters on the physical port while bypassing VLAN/PPP sub-interfaces.
	 * Never climb out of a physical port (DSA ports point at a shared CPU
	 * conduit), into a bridge, or onto a trunk carrying bridged LAN VLANs. */
	wanDev(wan, devs) {
		if (!wan)
			return null;

		let name = (wan.device && devs?.[wan.device]) ? wan.device : wan.l3_device;

		if (!name || !devs)
			return name || null;

		const seen = new Set();

		while (name && !seen.has(name)) {
			seen.add(name);

			const d = devs[name];
			const isVlan = d?.devtype == 'vlan' || /\.\d+$/.test(name);

			if (d && !isVlan && (d.devtype == 'dsa' || d.devtype == 'ethernet'))
				break;

			let parent = d?.parent;

			if (!parent && /\.\d+$/.test(name)) {
				const base = name.replace(/\.\d+$/, '');

				if (devs[base])
					parent = base;
			}

			if (!parent || !devs[parent] || devs[parent].devtype == 'bridge')
				break;

			const shared = Object.values(devs).some((x) =>
				x.name != name && x.master && (x.parent == parent || x.name.startsWith(parent + '.')));

			if (shared)
				break;

			name = parent;
		}

		return name;
	},

	/* Active default-route WAN interface, preferring online links and lowest
	 * metric so dual-WAN / failover setups pick the link carrying traffic. */
	findWan(ifaces, devs, mwan3, target) {
		const up = (ifaces || []).filter((i) => i.up && (i.l3_device || i.device));
		const mwanIfs = mwan3?.interfaces || {};
		const pick = (t) => {
			const cands = [];

			for (const i of up) {
				const r = (i.route || []).find((x) => x.target == t && x.mask == 0);

				if (!r)
					continue;

				const d = devs?.[this.wanDev(i, devs)];
				const carrierDown = d?.link && d.link.carrier === false ? 1 : 0;
				const base = i.interface?.replace(/_[46]$/, '');
				const ms = mwanIfs[i.interface] || (base != i.interface ? mwanIfs[base] : null);
				const mwanOff = ms?.enabled && [ 'offline', 'disconnecting', 'connecting' ].includes(ms.status);
				const off = (mwanOff || i.data?.mwan3_status == 'offline' || carrierDown) ? 1 : 0;

				cands.push({ i, off, metric: r.metric ?? i.metric ?? 0 });
			}

			cands.sort((a, b) => a.off - b.off || a.metric - b.metric);
			return cands[0]?.i;
		};

		return target ? pick(target) : (pick('0.0.0.0') || pick('::'));
	},

	rate(bits) {
		if (bits >= 1e9) return (bits / 1e9).toFixed(2) + ' Gbps';
		if (bits >= 1e6) return (bits / 1e6).toFixed(1) + ' Mbps';
		if (bits >= 1e3) return (bits / 1e3).toFixed(0) + ' kbps';
		return bits.toFixed(0) + ' bps';
	},

	/* fixed log scale for traffic, 10 kbps up to the link speed */
	bits(max) {
		const top = Math.log10(max), names = [ '100k', '1M', '10M', '100M', '1G', '10G' ];

		return {
			f: (v) => Math.max(0, Math.min(1, (Math.log10(v + 1) - 4) / (top - 4))),
			marks: names.map((n, i) => [ Math.pow(10, i + 5), n ]).filter((m) => Math.log10(m[0]) <= top)
		};
	},

	/* fixed log scale for counts */
	counts(max) {
		const top = Math.log10(max + 1);

		return {
			f: (v) => Math.max(0, Math.min(1, Math.log10(v + 1) / top)),
			marks: [ [ 10, '10' ], [ 100, '100' ], [ 1000, '1k' ], [ 10000, '10k' ] ].filter((m) => m[0] <= max)
		};
	},

	linear(min, max, marks) {
		return { f: (v) => Math.max(0, Math.min(1, (v - min) / (max - min))), marks };
	},

	/* extra seconds of history to keep, so a paused graph can be redrawn */
	keep: 0,

	push(hist, sample, window) {
		hist.push(sample);

		while (hist.length > 2 && hist[1].t < sample.t - (window || WINDOW) - 8 - this.keep)
			hist.shift();
	},

	signal(dbm) {
		return dbm >= -60 ? 'green' : dbm >= -70 ? 'amber' : 'rose';
	},

	/* blue, green, amber, red from 35 to 95 degrees C */
	/* colour against the sensor's own bands; without one, 75 warm and 95 hot */
	heat(c, s) {
		const { hot, warm } = bandsOf(s);
		const stops = [ [ warm - 40, 'cyan' ], [ warm - 20, 'green' ], [ warm, 'amber' ], [ hot, 'hot' ] ].map(([ at, name ]) => [ at, ...rgb(name).split(',').map(Number) ]);
		let i = 0;

		c = Math.max(warm - 40, Math.min(hot, c));

		while (i < 2 && c > stops[i + 1][0])
			i++;

		const a = stops[i], b = stops[i + 1], f = (c - a[0]) / (b[0] - a[0]);

		return [ 1, 2, 3 ].map((n) => Math.round(a[n] + (b[n] - a[n]) * f)).join(',');
	},

	/* one choice of unit for the whole theme; starts from the browser language */
	fahrenheit() {
		return load('unit', /-US$/i.test(navigator.language || '') ? 'F' : 'C') == 'F';
	},

	temp(c, digits) {
		return this.fahrenheit() ? (c * 9 / 5 + 32).toFixed(digits || 0) + ' °F' : c.toFixed(digits || 0) + ' °C';
	},

	choice(options, current, pick) {
		const box = E('span', { 'class': 'ae-tabs', 'role': 'group' }, options.map(([ id, label ]) =>
			E('button', {
				'type': 'button',
				'data-id': id,
				'aria-pressed': id == current ? 'true' : 'false',
				'click': () => { box.mark(id); pick(id); }
			}, [ label ])));

		box.mark = (id) => box.querySelectorAll('button').forEach((b) =>
			b.setAttribute('aria-pressed', b.getAttribute('data-id') == id ? 'true' : 'false'));

		return box;
	},

	unitSwitch(changed) {
		return this.choice([ [ 'C', '°C' ], [ 'F', '°F' ] ], this.fahrenheit() ? 'F' : 'C', (id) => {
			store('unit', id);
			changed();
		});
	},

	/* everyday names for sensors; the technical one stays as the tooltip */
	sensorName(s, wifi) {
		if (s.net)
			return s.wan ? _('WAN port') : _('%s port').format(s.net.replace(/^lan(\d+)$/, 'LAN $1').replace(/^sfp(\d+)$/i, 'SFP $1'));

		const phy = (s.tech.match(/phy\d+/) || [])[0];

		if (phy) {
			const bands = Object.values(wifi || {}).filter((r) => r.iwinfo?.phy == phy).map((r) => this.BANDS[r.config?.band]).filter((b) => b);
			return bands.length ? bands.join(' / ') + ' Wi-Fi' : _('Wi-Fi radio');
		}

		if (/cpu|soc|x86_pkg|coretemp|k10temp/i.test(s.tech))
			return _('Processor');

		if (/nvme|drivetemp/i.test(s.tech))
			return _('Drive');

		return s.tech.replace(/[_-]+/g, ' ');
	},

	/* size a canvas to its box; returns null when there is nothing to draw on */
	surface(c) {
		const w = c.clientWidth, h = c.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);

		if (!w || !h || h > 2000)
			return null;

		if (c.width != Math.round(w * dpr) || c.height != Math.round(h * dpr)) {
			c.width = Math.round(w * dpr);
			c.height = Math.round(h * dpr);
		}

		const g = c.getContext('2d');

		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		g.font = '10px ui-monospace, Menlo, Consolas, monospace';

		return { g, w, h };
	},

	/* value at time t, eased between samples */
	at(key, t, map, h) {
		let i = h.length - 1;

		if (i < 0)
			return 0;

		while (i > 0 && h[i].t > t)
			i--;

		if (i == h.length - 1 || h[i].t > t)
			return map(h[i][key]);

		const f = (t - h[i].t) / (h[i + 1].t - h[i].t), e = f * f * (3 - 2 * f);

		return map(h[i][key]) * (1 - e) + map(h[i + 1][key]) * e;
	},

	/* histories as ribbons receding into the distance: "now" is at the front
	 * right, older values flow away to the left. Back ribbon first.
	 * opts: scale, motion, window, margin (room on the right for lane tags)
	 * lane.heat(v) colours a ribbon by its own value; lane.tag(v) labels its end */
	stream(canvas, lanes, t, opts) {
		const s = this.surface(canvas);

		if (!s || !lanes.length)
			return;

		const { g, w, h } = s, grid = rgb('line'), muted = `rgb(${rgb('muted')})`;
		const WIN = opts.window || WINDOW, map = opts.scale.f, n = lanes.length;
		const right = w - (opts.margin || 44), floor = h - 16, rise = h * .87;
		const vx = w * .2, vy = h * .12;          /* vanishing point */
		const back = n > 2 ? Math.min(.62, .26 + .09 * (n - 2)) : .26, thick = .06;             /* lane spacing and ribbon depth */

		/* age in seconds, height 0..1, lane depth -> screen */
		const pt = (age, y, z) => {
			const k = 1 / (1 + z + age / WIN * .9);
			const x = right - age / WIN * w * 1.5;
			return [ vx + (x - vx) * k, vy + (floor - vy - y * rise) * k ];
		};
		const line = (a, b) => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
		const fade = (tone, near, far) => {
			const gr = g.createLinearGradient(pt(WIN, 0, back)[0], 0, right, 0);
			gr.addColorStop(0, `rgba(${tone},0)`);
			gr.addColorStop(.35, `rgba(${tone},${far})`);
			gr.addColorStop(1, `rgba(${tone},${near})`);
			return gr;
		};

		g.lineJoin = g.lineCap = 'round';

		/* floor: rails along the stream, cross bars moving with it */
		g.lineWidth = 1;
		g.strokeStyle = fade(rgb('cyan'), .3, .12);

		for (let i = 0; i <= 4; i++)
			line(pt(0, 0, (back + thick) * i / 4), pt(WIN, 0, (back + thick) * i / 4));

		const bar = WIN / 9;

		for (let a = ((t % bar) + bar) % bar; a < WIN; a += bar)
			line(pt(a, 0, 0), pt(a, 0, back + thick));

		/* fixed height marks: along the far wall, then forward to the front
		 * post, so either ribbon can be read where a mark crosses it */
		for (const [ value, label ] of opts.scale.marks) {
			const y = map(value), front = pt(0, y, 0), wall = pt(0, y, back + thick);

			g.strokeStyle = fade(grid, .24, .1);
			line(wall, pt(WIN, y, back + thick));
			g.strokeStyle = `rgba(${grid},.24)`;
			line(front, wall);
			g.fillStyle = muted;
			g.textAlign = 'left';
			g.fillText(label, front[0] + 8, front[1] + 3);
		}

		const ends = [];

		lanes.forEach((lane, i) => {
			const { key, hist } = lane, tone = lane.heat ? lane.heat(this.at(key, t, (v) => v, hist)) : rgb(lane.rgb);

			if (!hist.length)
				return;

			const step = WIN / 180, oldest = Math.max(hist[0].t, t - WIN), z = lanes.length > 1 ? back * (1 - i / (lanes.length - 1)) : 0;
			const pts = [ [ 0, this.at(key, t, map, hist) ] ];

			/* fixed time steps, so the shape moves instead of shimmering */
			for (let s = Math.floor(t / step) * step; s > oldest; s -= step)
				if (s < t)
					pts.push([ t - s, this.at(key, s, map, hist) ]);

			if (oldest < t && t - oldest > pts[pts.length - 1][0] + 1e-6)
				pts.push([ t - oldest, this.at(key, oldest, map, hist) ]);

			const trace = (z0, rev) => (rev ? pts.slice().reverse() : pts).forEach(([ a, y ]) => g.lineTo(...pt(a, y, z0)));
			const end = pts[pts.length - 1][0];

			/* a heat ribbon changes colour along its length */
			const tint = !lane.heat ? (near, far) => fade(tone, near, far) : (near, far) => {
				const x0 = pt(end, 0, z)[0], gr = g.createLinearGradient(x0, 0, right, 0), span = (right - x0) || 1;

				for (let k = 0; k <= 16; k++) {
					const p = pts[Math.round((pts.length - 1) * (1 - k / 16))], age = p[0] / WIN;
					const al = age > .65 ? far * (1 - age) / .35 : far + (near - far) * (1 - age / .65);

					gr.addColorStop(Math.max(0, Math.min(1, (pt(p[0], 0, z)[0] - x0) / span)),
						`rgba(${lane.heat(this.at(key, t - p[0], (v) => v, hist))},${al.toFixed(3)})`);
				}

				return gr;
			};

			/* top surface */
			g.beginPath();
			trace(z + thick);
			trace(z, true);
			g.closePath();
			g.fillStyle = tint(.55, .25);
			g.fill();

			/* front face */
			g.beginPath();
			g.moveTo(...pt(0, 0, z));
			trace(z);
			g.lineTo(...pt(end, 0, z));
			g.closePath();
			g.fillStyle = tint(.34, .12);
			g.fill();

			/* glowing edge */
			for (const [ lw, al ] of [ [ 9, .1 ], [ 5, .18 ], [ 2, 1 ] ]) {
				g.beginPath();
				trace(z);
				g.lineWidth = lw;
				g.strokeStyle = tint(al, al * .5);
				g.stroke();
			}

			/* leading edge: end cap and pulse */
			const head = pt(0, pts[0][1], z), base = pt(0, 0, z), headB = pt(0, pts[0][1], z + thick), baseB = pt(0, 0, z + thick);

			g.beginPath();
			g.moveTo(...head); g.lineTo(...headB); g.lineTo(...baseB); g.lineTo(...base);
			g.closePath();
			g.fillStyle = `rgba(${tone},.7)`;
			g.fill();

			const beat = opts.motion ? .5 + .5 * Math.sin((t % 3600) * 5) : .5;
			const glow = g.createRadialGradient(head[0], head[1], 0, head[0], head[1], 16 + beat * 6);

			glow.addColorStop(0, `rgba(${tone},.75)`);
			glow.addColorStop(1, `rgba(${tone},0)`);
			g.fillStyle = glow;
			g.beginPath(); g.arc(head[0], head[1], 22, 0, 7); g.fill();
			g.fillStyle = '#fff';
			g.beginPath(); g.arc(head[0], head[1], 2.6, 0, 7); g.fill();

			if (lane.tag && opts.margin)
				ends.push({ head, tone, text: lane.tag(this.at(key, t, (v) => v, hist)) });
		});

		/* tags beside the ribbon ends, spread so they never overlap */
		const gap = Math.min(44, (h - 12) / (ends.length || 1));
		let y = 0;

		ends.forEach((e) => { e.y = y = Math.max(y + gap, e.head[1], gap / 2 + 4); });

		for (let i = ends.length - 1, low = h - gap / 2; i >= 0; i--, low -= gap)
			ends[i].y = Math.min(ends[i].y, low);

		for (const e of ends) {
			const x = right + 50;

			g.beginPath();
			g.moveTo(e.head[0] + 6, e.head[1]);
			g.bezierCurveTo(right + 22, e.head[1], right + 22, e.y, x - 6, e.y);
			g.lineWidth = 1;
			g.strokeStyle = `rgba(${e.tone},.55)`;
			g.stroke();
			g.textAlign = 'left';
			g.font = '600 13px ui-sans-serif, system-ui, sans-serif';
			g.fillStyle = `rgb(${rgb('text')})`;
			g.fillText(e.text[0], x, e.y - 1);
			g.textAlign = 'right';
			g.font = '700 15px ui-monospace, Menlo, Consolas, monospace';
			g.fillStyle = `rgb(${e.tone})`;
			g.fillText(e.text[1], w - 2, e.y);
			g.textAlign = 'left';
			g.font = '11px ui-monospace, Menlo, Consolas, monospace';
			g.fillStyle = muted;
			g.fillText(e.text[2], x, e.y + 14);
		}
	},
});
