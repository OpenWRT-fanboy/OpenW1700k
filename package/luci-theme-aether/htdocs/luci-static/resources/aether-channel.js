'use strict';
'require baseclass';
'require rpc';
'require aether-lib as lib';

/* Aether theme: the suggested channel, above Status -> Channel Analysis.
 * Read-only: it listens to the air and never changes a channel. */

const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });
const callSurvey = rpc.declare({ object: 'iwinfo', method: 'survey', params: [ 'device' ], expect: { results: [] } });
const callScan = rpc.declare({ object: 'iwinfo', method: 'scan', params: [ 'device' ], expect: { results: [] } });

const safe = (p, d) => L.resolveDefault(p, d);
const now = () => performance.now() / 1000;
const rgb = (c) => 'color:' + lib.css(c);
const row = (...a) => lib.row(...a);

/* 2.4 GHz channel scores, 0 to 10: fewer and weaker overlapping networks
 * score higher. Only 1, 6 and 11 are offered because they do not overlap.
 * Same method as the owner's WiFi Analyzer. */
function scoreChannels(nets) {
	return [ 1, 6, 11 ].map((ch) => {
		const f = 2407 + ch * 5;
		const load = nets.reduce((sum, n) => {
			const overlap = Math.max(0, Math.min(n.hi, f + 10) - Math.max(n.lo, f - 10)) / 20;
			return sum + overlap * Math.min(1, Math.max(0, (n.signal + 95) / 40));
		}, 0);

		return { ch, score: 10 / (1 + load / 2), count: nets.filter((n) => n.lo < f + 10 && n.hi > f - 10).length };
	});
}

return baseclass.extend({
	__init__() {
		const air = {}, names = {}, seen = {}, advice = E('div', { 'class': 'ae-advice' }), radar = E('span');
		let aps = [], stations = [], scanning = false, scanned = 0, tried = now();

		/* 5 GHz channels 52 to 144 are shared with radar in most countries */
		const showRadar = () => {
			const ap = aps.find((x) => x.band == '5g'), w = +(ap?.htmode || '').replace(/\D/g, '') || 20;
			const ch = +ap?.channel || 0, first = w >= 160 ? (ch < 68 ? 36 : 100) : ch, on = (ch >= 52 && ch <= 144) || (w >= 160 && first == 36);

			radar.textContent = !ch ? '' : on ? ' ' + _('You are using them now (channel %d, %d MHz wide).').format(ch, w) : ' ' + _('You are not using them now.');
		};
		const showAdvice = () => showRadar() || advice.replaceChildren(...aps.filter((ap, i) => aps.findIndex((x) => x.band == ap.band) == i).map((ap) => {
			const band = lib.BANDS[ap.band] || ap.ssid, color = rgb(lib.BAND_RGB[ap.band] || lib.DOWN), pct = air[ap.dev]?.pct;
			const tile = (big, verdict, why, extra) => E('div', {}, [
				E('div', { 'class': 'ae-sub' }, [ _('%s, now on %s').format(band, ap.channel) ]),
				E('div', { 'class': 'ae-pick' }, [ E('b', { 'style': color }, [ big ]), E('span', {}, [ E('strong', {}, [ verdict ]), E('br'), why ]) ]),
				...extra
			]);

			if (ap.band != '2g') {
				if (pct == null)
					return tile('…', _('Measuring'), _('Watching how busy this channel is.'), []);

				return tile(String(ap.channel), pct < 30 ? _('Stay on %s').format(ap.channel) : pct < 60 ? _('Fine for now') : _('Worth trying another'),
					_('The air here is %d%% busy.').format(pct), []);
			}

			const nets = Object.values(seen);

			if (!scanned)
				return tile('…', _('Scanning'), _('Listening for neighbouring networks.'), []);

			const marks = scoreChannels(nets), best = marks.slice().sort((a, b) => b.score - a.score)[0];
			const mine = marks.find((m) => m.ch == ap.channel), move = !mine || best.score - mine.score >= 2;
			const pick = move ? best : mine;

			return tile(String(pick.ch), move ? _('Try channel %d').format(pick.ch) : _('Stay on %s').format(pick.ch),
				!mine ? _('Channel %s overlaps its neighbours. 1, 6 and 11 do not.').format(ap.channel)
					: move ? _('It scores %s against %s for where you are.').format(best.score.toFixed(1), mine.score.toFixed(1))
					: best == mine ? _('It is the clearest of the three.') : _('Channel %d is only slightly clearer, not worth a move.').format(best.ch),
				[ E('div', { 'class': 'ae-rows' }, marks.map((m) => row((m.ch == ap.channel ? _('Channel %d (now)') : _('Channel %d')).format(m.ch),
					[ [ m.score * 10, m == pick ? lib.UP : 'slate' ] ], N_(m.count, '%s / 10 • %d network', '%s / 10 • %d networks').format(m.score.toFixed(1), m.count)))) ]);
		}));

		/* looks at the other channels for a second or two, so not often */
		const scan = async () => {
			const ap = aps.find((x) => x.band == '2g');

			if (!ap || scanning || document.hidden)
				return;

			scanning = true;

			const found = await safe(callScan(ap.dev), []), t = now();
			const own = [ ...stations, ...Object.keys(names) ].map((m) => m.slice(-8));

			for (const n of found) {
				const id = n.bssid.toLowerCase(), old = seen[id], side = n.ht_operation?.secondary_channel_offset;

				/* hotspots of our own devices follow our channel: not neighbours */
				if (n.mhz > 2500 || own.includes(id.slice(-8)))
					continue;

				seen[id] = {
					signal: old ? (old.signal + n.signal) / 2 : n.signal, t,
					lo: n.mhz - (side == 'below' ? 30 : 10), hi: n.mhz + (side == 'above' ? 30 : 10)
				};
			}

			for (const id in seen)
				if (t - seen[id].t > 400)
					delete seen[id];

			if (found.length)
				scanned = t;

			tried = t;
			scanning = false;
			showAdvice();
		};

		const slow = async () => {
			const [ wifi, hints ] = await Promise.all([ safe(callWireless(), {}), safe(callHints(), {}) ]);

			aps = lib.accessPoints(wifi);
			root.hidden = !aps.length;

			for (const mac in hints)
				names[mac.toLowerCase()] = true;

			stations = (await Promise.all(aps.map((ap) => safe(callAssoc(ap.dev), [])))).flat().map((st) => st.mac.toLowerCase());

			await Promise.all(aps.map(async (ap) => {
				const c = (await safe(callSurvey(ap.dev), [])).find((x) => x.mhz == ap.mhz), old = air[ap.dev];

				if (c?.active_time)
					air[ap.dev] = {
						a: c.active_time, b: c.busy_time,
						pct: old && c.active_time > old.a ? Math.max(0, Math.min(100, 100 * (c.busy_time - old.b) / (c.active_time - old.a))) : old?.pct
					};
			}));
			showAdvice();
		};

		const root = E('div', { 'class': 'ae-card ae-channel' }, [
			E('div', { 'class': 'ae-label' }, [
				E('span', {}, [ _('Suggested channel') ]),
				E('a', { 'href': L.url('admin/network/wireless') }, [ _('change it ›') ]),
				E('button', { 'type': 'button', 'class': 'ae-motion', 'click': scan }, [ _('Scan again') ]),
				lib.help(_('About suggested channels'), [
					[ '2.4 GHz', _('Scored from the networks heard nearby: fewer and weaker ones score higher. Only 1, 6 and 11 are offered because they do not overlap. A move is suggested only when it is clearly better.') ],
					[ '5 GHz', _('Judged on how busy your current channel is. The radio may refuse to look at other channels while it is in use, so they cannot be compared from here.') ],
					[ _('Radar (DFS) channels, 5 GHz only'), [ _('Channels 52 to 144 are shared with weather and military radar. The router must listen for at least a minute before using one, and must leave at once if it hears radar, so Wi-Fi can drop briefly. In return they are often the quietest.'), radar ] ],
					[ _('Your own gadgets'), _('Hotspots from devices on your Wi-Fi, such as a Roku, follow your channel and are not counted.') ]
				])
			]),
			advice
		]);
		const view = document.querySelector('#view');

		root.hidden = true;
		view.parentNode.insertBefore(root, view);

		/* its own timer: the page below stops LuCI's poller once it has scanned.
		 * That scan goes first, as a radio only runs one at a time; while none
		 * has worked yet, try again every 10 seconds, afterwards every 2 minutes */
		const run = async () => {
			if (document.hidden)
				return;

			await slow();

			if (now() - tried >= (scanned ? 120 : 10))
				await scan();
		};
		const loop = () => run().catch((e) => console.error('aether-channel', e)).then(() => setTimeout(loop, 5000));

		loop();
	}
});
