'use strict';
'require baseclass';
'require poll';
'require rpc';
'require aether-lib as lib';

/* Aether theme: live CAKE queues above the SQM QoS settings.
 * Read-only: one `tc -s qdisc` dump a second, through luci.aether. */

const callSqm = rpc.declare({ object: 'luci.aether', method: 'sqm', expect: { qdiscs: [] } });

/* cake's traffic classes ("tins"), lowest priority first */
const TINS = {
	besteffort: [ _('All traffic') ],
	diffserv3: [ _('Bulk'), _('Best effort'), _('Voice') ],
	diffserv4: [ _('Bulk'), _('Best effort'), _('Video'), _('Voice') ]
};

function ms(us) {
	return (us >= 10000 ? (us / 1000).toFixed(0) : (us / 1000).toFixed(1)) + ' ms';
}

function count(n) {
	return (+n || 0).toLocaleString();
}

/* green under cake's target, amber up to twice it, red beyond */
function delayColor(us, target) {
	return lib.css(us <= target ? 'green' : us <= target * 2 ? 'amber' : 'rose');
}

return baseclass.extend({
	__init__() {
		this.prev = {};
		this.box = E('div', { 'class': 'ae-sqm-list' }, [ E('em', {}, [ _('Reading the queues…') ]) ]);

		const root = E('div', { 'class': 'ae-card ae-sqm' }, [
			E('div', { 'class': 'ae-label' }, [
				E('span', {}, [ _('Live queues') ]),
				E('span', { 'class': 'ae-tag' }, [ _('updates every second') ])
			]),
			this.box
		]);
		const view = document.querySelector('#view');

		view.parentNode.insertBefore(root, view);
		poll.add(() => this.tick(), 1);
		this.tick();
	},

	async tick() {
		const list = await L.resolveDefault(callSqm(), null);
		const now = performance.now() / 1000;

		/* the call failed: keep what is shown */
		if (!Array.isArray(list))
			return;

		if (!list.length) {
			this.prev = {};
			this.box.replaceChildren(E('p', { 'class': 'ae-sqm-off' }, [
				_('SQM is not running right now. Turn it on below and save, and its queues show up here.')
			]));
			return;
		}

		/* upload first, then download */
		list.sort((a, b) => this.down(a) - this.down(b) || L.naturalCompare(a.dev, b.dev));
		this.box.replaceChildren(...list.map((q) => this.card(q, now)));
		this.prev = Object.fromEntries(list.map((q) => [ q.dev, { t: now, q } ]));
	},

	down(q) {
		return (q.options?.ingress || /^ifb/.test(q.dev || '')) ? 1 : 0;
	},

	card(q, now) {
		const before = this.prev[q.dev], dt = before ? now - before.t : 0;
		const per = (a, b) => dt > .2 ? Math.max(0, (a - b) / dt) : 0;
		const o = q.options || {}, down = this.down(q);
		const shaped = (o.bandwidth || 0) * 8, live = per(q.bytes, before?.q.bytes ?? q.bytes) * 8;
		const names = TINS[o.diffserv] || (q.tins || []).map((t, i) => _('Class %d').format(i + 1));
		const tins = (q.tins || []).map((t, i) => ({ t, i, b: before?.q.tins?.[i] })).reverse();
		const use = shaped ? Math.min(100, live / shaped * 100) : 0;

		const row = ({ t, i, b }) => E('tr', {}, [
			E('td', {}, [ names[i] || _('Class %d').format(i + 1) ]),
			E('td', { 'style': 'color:' + delayColor(t.avg_delay_us, t.target_us) }, [ ms(t.avg_delay_us) ]),
			E('td', { 'style': 'color:' + delayColor(t.peak_delay_us, t.target_us * 4) }, [ ms(t.peak_delay_us) ]),
			E('td', {}, [ ms(t.target_us) ]),
			E('td', {}, [ count(t.drops), this.rise(per(t.drops, b?.drops ?? t.drops)) ]),
			E('td', {}, [ count(t.ecn_mark), this.rise(per(t.ecn_mark, b?.ecn_mark ?? t.ecn_mark)) ]),
			E('td', {}, [ String((t.sparse_flows || 0) + (t.bulk_flows || 0)) ])
		]);

		return E('div', { 'class': 'ae-sqm-q' }, [
			E('div', { 'class': 'ae-sqm-head' }, [
				E('b', { 'style': 'color:' + lib.css(down ? 'cyan' : 'green') }, [ down ? '↓ ' + _('Download') : '↑ ' + _('Upload') ]),
				E('span', { 'class': 'ae-tag' }, [ q.dev ]),
				E('span', {}, [ _('%s now, shaped to %s').format(lib.rate(live), shaped ? lib.rate(shaped) : _('no limit')) ])
			]),
			E('div', { 'class': 'ae-bar' }, [ E('i', { 'style': 'width:%.1f%%;background:%s'.format(use, lib.css(down ? 'cyan' : 'green')) }) ]),
			E('table', { 'class': 'ae-sqm-tins' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, [ _('Traffic class') ]), E('th', {}, [ _('Delay') ]), E('th', {}, [ _('Peak') ]),
					E('th', {}, [ _('Target') ]), E('th', {}, [ _('Dropped') ]), E('th', {}, [ _('ECN marked') ]), E('th', {}, [ _('Flows') ])
				])),
				E('tbody', {}, tins.map(row))
			]),
			E('small', {}, [ [
				_('Queued: %s').format('%1024.1mB'.format(q.backlog || 0)),
				o['ack-filter'] && o['ack-filter'] != 'disabled'
					? _('ACKs filtered: %s').format(count((q.tins || []).reduce((n, t) => n + (t.ack_drops || 0), 0))) : null,
				_('Delay is how long packets wait in the queue. Green is under cake\'s target.')
			].filter(Boolean).join(' • ') ])
		]);
	},

	/* "+3/s" beside a counter that is moving */
	rise(v) {
		return v >= .5 ? E('span', { 'class': 'ae-sqm-rise' }, [ ' +' + Math.round(v) + '/s' ]) : '';
	}
});
