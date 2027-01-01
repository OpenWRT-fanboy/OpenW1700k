'use strict';
'require view';
'require fs';
'require rpc';
'require ui';

/* Aether theme: System -> Scheduled Tasks. Builds and explains crontab lines;
 * the file itself stays editable as text. With any other theme active the
 * stock page is loaded instead. */

const FILE = '/etc/crontabs/root';
const RANGES = [ [ 0, 59 ], [ 0, 23 ], [ 1, 31 ], [ 1, 12 ], [ 0, 6 ] ];
const NAMES = [ null, null, null, 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' '), 'sun mon tue wed thu fri sat'.split(' ') ];

/* without a battery clock the router boots with an old time; the pause and
 * the touched file keep a scheduled restart from firing twice */
const REBOOT = 'sleep 70 && touch /etc/banner && reboot';

const ACTIONS = [
	[ 'reboot', _('Restart the router'), REBOOT ],
	[ 'wifi', _('Restart Wi-Fi'), '/sbin/wifi down; /sbin/wifi up' ],
	[ 'wifi-off', _('Turn Wi-Fi off'), '/sbin/wifi down' ],
	[ 'wifi-on', _('Turn Wi-Fi on'), '/sbin/wifi up' ],
	[ 'wan', _('Reconnect the internet'), '/sbin/ifup wan' ],
	[ 'service', _('Reload or restart a service'), null ],
	[ 'custom', _('Run my own command'), null ]
];

const callServices = rpc.declare({ object: 'rc', method: 'list', expect: { '': {} } });

/* weekday names, Sunday first, in the language of the page */
const weekdays = (form) => [ 2, 3, 4, 5, 6, 7, 8 ].map((d) => {
	const day = new Date(2000, 0, d);

	try { return day.toLocaleDateString(document.documentElement.lang || 'en', { weekday: form }); }
	catch (e) { return day.toLocaleDateString('en', { weekday: form }); }
});
const DAYS = weekdays('long'), SHORT = weekdays('short');

const two = (n) => String(n).padStart(2, '0');
const clock = (h, m) => new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const isNum = (s) => /^\d+$/.test(s);
const words = (list) => list.length < 2 ? list.join('') : _('%s and %s').format(list.slice(0, -1).join(', '), list[list.length - 1]);

function validField(text, i) {
	const [ lo, hi ] = RANGES[i];
	const value = (s) => isNum(s) ? +s : NAMES[i]?.includes(s.toLowerCase()) ? NAMES[i].indexOf(s.toLowerCase()) + lo : -1;
	const ok = (s) => value(s) >= lo && value(s) <= hi;

	return text.split(',').every((part) => {
		const m = part.match(/^(\*|\w+)(?:-(\w+))?(?:\/(\d+))?$/);

		return m && (m[1] == '*' ? !m[2] : ok(m[1])) && (!m[2] || ok(m[2])) && (!m[3] || +m[3] > 0);
	});
}

/* one crontab line, or null for comments and anything that is no schedule */
function parse(line) {
	const m = line.match(/^\s*(#?)\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s*$/);

	if (!m || !m.slice(2, 7).every(validField))
		return null;

	return { on: !m[1], f: m.slice(2, 7), cmd: m[7] };
}

function dayList(f) {
	const out = new Set();

	for (const part of f.split(',')) {
		const m = part.match(/^([0-6])(?:-([0-6]))?$/);

		if (!m || (m[2] && +m[2] < +m[1]))
			return null;

		for (let d = +m[1]; d <= +(m[2] ?? m[1]); d++)
			out.add(d);
	}

	return [ ...out ].sort();
}

/* crontab fields to the choices on the form */
function toForm(f) {
	const [ min, hour, dom, mon, dow ] = f, step = (s) => s.match(/^\*\/(\d+)$/)?.[1];
	const any = dom == '*' && mon == '*' && dow == '*', at = isNum(min) && isNum(hour) ? two(+hour) + ':' + two(+min) : null;

	if (any && hour == '*' && step(min))
		return { how: 'minutes', n: step(min) };
	if (any && isNum(min) && (hour == '*' || step(hour)))
		return { how: 'hours', n: step(hour) || '1', past: String(+min) };
	if (any && at)
		return { how: 'day', at };
	if (at && dom == '*' && mon == '*' && dayList(dow))
		return { how: 'week', at, days: dayList(dow) };
	if (at && mon == '*' && dow == '*' && isNum(dom))
		return { how: 'month', at, date: String(+dom) };

	return { how: 'cron', cron: f.join(' ') };
}

function explain(f) {
	const s = toForm(f), at = s.at && clock(...s.at.split(':'));

	switch (s.how) {
	case 'minutes':
		return +s.n == 1 ? _('Every minute') : _('Every %d minutes').format(s.n);
	case 'hours':
		return (+s.n == 1 ? _('Every hour') : _('Every %d hours').format(s.n)) + ', ' + (+s.past ? N_(+s.past, 'at %d minute past', 'at %d minutes past').format(s.past) : _('on the hour'));
	case 'day':
		return _('Every day at %s').format(at);
	case 'week':
		return (s.days.length == 7 ? _('Every day at %s') : s.days.join() == '1,2,3,4,5' ? _('Weekdays at %s') : s.days.join() == '0,6' ? _('Weekends at %s')
			: _('Every %s at %s').replace('%s', words(s.days.map((d) => DAYS[d])))).format(at);
	case 'month':
		return _('Day %d of every month at %s').format(s.date, at) + (+s.date > 28 ? ' ' + _('(skipped in shorter months)') : '');
	}

	return f.join(' ') == '* * * * *' ? _('Every minute') : _('Own timing: %s').format(f.join(' '));
}

function nameOf(cmd) {
	const known = ACTIONS.find((a) => a[2] == cmd), svc = cmd.match(/^\/etc\/init\.d\/([\w.-]+) (reload|restart|start|stop)$/);

	if (known)
		return known[1];
	if (svc)
		return { reload: _('Reload %s'), restart: _('Restart %s'), start: _('Start %s'), stop: _('Stop %s') }[svc[2]].format(svc[1]);
	if (/^(\/sbin\/)?reboot$/.test(cmd))
		return _('Restart the router');

	return _('Run a command');
}

const option = ([ value, label ]) => E('option', { 'value': value }, [ label ]);
const field = (label, node) => E('label', { 'class': 'ae-field' }, [ E('span', {}, [ label ]), node ]);

return view.extend({
	__init__() {
		if (/\/aether$/.test(L.env.media))
			return this.super('__init__', []);

		return L.require('view.system.crontab').catch((err) => L.error(err));
	},

	load() {
		return Promise.all([ L.resolveDefault(fs.read(FILE), ''), L.resolveDefault(callServices(), {}) ]);
	},

	render([ crontab, services ]) {
		const readonly = !L.hasViewPermission() || null;
		let saved = crontab || '', editing = null, busy = false, note = null;

		const select = (list) => E('select', { 'class': 'cbi-input-select', 'change': () => refresh() }, list.map(option));
		const input = (attrs) => E('input', Object.assign({ 'class': 'cbi-input-text', 'input': () => refresh() }, attrs));

		const what = select(ACTIONS);
		const service = select(Object.keys(services).sort().map((s) => [ s, s ]));
		const verb = select([ [ 'reload', _('Reload') ], [ 'restart', _('Restart') ], [ 'start', _('Start') ], [ 'stop', _('Stop') ] ]);
		const command = input({ 'type': 'text', 'placeholder': '/root/backup.sh', 'spellcheck': 'false' });
		const how = select([ [ 'day', _('Every day') ], [ 'week', _('On certain weekdays') ], [ 'month', _('Once a month') ],
			[ 'hours', _('Every few hours') ], [ 'minutes', _('Every few minutes') ], [ 'cron', _('My own cron timing') ] ]);
		const at = input({ 'type': 'time', 'value': '03:30' });
		const date = select(Array.from({ length: 31 }, (v, i) => [ String(i + 1), _('Day %d').format(i + 1) ]));
		const hours = select([ 1, 2, 3, 4, 6, 8, 12 ].map((n) => [ String(n), n == 1 ? _('Every hour') : _('%d hours').format(n) ]));
		const past = input({ 'type': 'number', 'min': 0, 'max': 59, 'value': '0' });
		const minutes = select([ 5, 10, 15, 20, 30 ].map((n) => [ String(n), _('%d minutes').format(n) ]));
		const cron = input({ 'type': 'text', 'placeholder': '30 3 * * 1-5', 'spellcheck': 'false' });
		const days = DAYS.map((name, i) => E('button', {
			'type': 'button', 'class': 'ae-day', 'title': name, 'aria-label': name, 'aria-pressed': 'false',
			'click': (ev) => { press(ev.currentTarget, ev.currentTarget.getAttribute('aria-pressed') != 'true'); refresh(); }
		}, [ SHORT[i] ]));
		const press = (b, on) => b.setAttribute('aria-pressed', on ? 'true' : 'false');

		const parts = {
			service: field(_('Service'), service), verb: field(_('Do what'), verb), command: field(_('Command'), command),
			at: field(_('Time'), at), days: E('div', { 'class': 'ae-field' }, [ E('span', {}, [ _('Days') ]), E('div', { 'class': 'ae-days' }, days) ]),
			date: field(_('Date'), date), hours: field(_('How far apart'), hours), past: field(_('Minutes past the hour'), past),
			minutes: field(_('How far apart'), minutes), cron: field(_('Minute, hour, date, month, weekday'), cron)
		};
		const shown = {
			day: [ 'at' ], week: [ 'days', 'at' ], month: [ 'date', 'at' ], hours: [ 'hours', 'past' ], minutes: [ 'minutes' ], cron: [ 'cron' ],
			service: [ 'verb', 'service' ], custom: [ 'command' ]
		};

		/* the form as one crontab line, or the reason there is none yet */
		const build = () => {
			const [ h, m ] = at.value.split(':').map(Number), picked = days.flatMap((b, i) => b.getAttribute('aria-pressed') == 'true' ? [ i ] : []);
			const cmd = what.value == 'service' ? (service.value ? '/etc/init.d/%s %s'.format(service.value, verb.value) : '')
				: what.value == 'custom' ? command.value.trim() : ACTIONS.find((a) => a[0] == what.value)[2];

			if (!cmd)
				return { error: what.value == 'custom' ? _('Type the command to run.') : _('Pick a service.') };
			if (shown[how.value].includes('at') && !at.value)
				return { error: _('Pick a time.') };
			if (how.value == 'week' && !picked.length)
				return { error: _('Pick at least one day.') };
			if (how.value == 'hours' && !(past.value !== '' && Number.isInteger(+past.value) && +past.value >= 0 && +past.value <= 59))
				return { error: _('Minutes past the hour go from 0 to 59.') };

			const f = {
				day: () => [ m, h, '*', '*', '*' ],
				week: () => [ m, h, '*', '*', picked.join(',') ],
				month: () => [ m, h, date.value, '*', '*' ],
				hours: () => [ +past.value, hours.value == '1' ? '*' : '*/' + hours.value, '*', '*', '*' ],
				minutes: () => [ '*/' + minutes.value, '*', '*', '*', '*' ],
				cron: () => cron.value.trim().split(/\s+/)
			}[how.value]().map(String);

			if (f.length != 5 || !f.every(validField))
				return { error: _('That needs five valid cron fields, such as 30 3 * * 1-5.') };

			return { f, cmd, line: f.join(' ') + ' ' + cmd };
		};

		const preview = E('div', { 'class': 'ae-cron-say', 'aria-live': 'polite' }), list = E('div', { 'class': 'ae-tasks' });
		const heading = E('span'), hint = E('div', { 'class': 'ae-sub' });
		const add = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-save', 'click': () => submit() });
		const cancel = E('button', { 'type': 'button', 'class': 'cbi-button', 'click': () => { editing = null; refresh(); } }, [ _('Cancel') ]);
		const text = E('textarea', { 'rows': 10, 'spellcheck': 'false', 'disabled': readonly, 'input': () => refresh() });
		const keep = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-save', 'click': () => commit(text.value, _('Saved.'), true) }, [ _('Save text') ]);
		const drop = E('button', { 'type': 'button', 'class': 'cbi-button', 'click': () => { text.value = saved; refresh(); } }, [ _('Discard') ]);

		const refresh = () => {
			const r = build(), dirty = text.value != saved, show = [ ...(shown[what.value] || []), ...shown[how.value] ];

			for (const k in parts)
				parts[k].hidden = !show.includes(k);

			heading.textContent = editing == null ? _('Add a task') : _('Change this task');
			add.textContent = editing == null ? _('Add task') : _('Save change');
			add.disabled = !!r.error || dirty || busy || !!readonly;
			cancel.hidden = editing == null;
			hint.textContent = dirty ? _('You have unsaved changes in the text below. Save or discard them first.')
				: what.value == 'reboot' ? _('Waits 70 seconds first, so a wrong clock after start-up cannot set off a second restart.')
				: what.value == 'wifi-off' ? _('Wi-Fi stays off until something turns it on. Add a second task for that.') : '\u00a0';
			preview.replaceChildren(...(r.error ? [ r.error ] : [ E('strong', {}, [ nameOf(r.cmd) + ': ' + explain(r.f) ]), E('code', {}, [ r.line ]) ]));
			keep.disabled = drop.disabled = !dirty || busy;
			list.querySelectorAll('button').forEach((b) => b.disabled = dirty || busy || !!readonly);
		};

		const showList = () => {
			const rows = saved.split('\n').flatMap((line, i) => {
				const t = parse(line);

				/* crond may still run what the page cannot read, so never hide it */
				if (!t && line.trim() && !/^\s*#/.test(line))
					return [ E('div', { 'class': 'ae-task' }, [
						E('div', {}, [ E('strong', {}, [ _('A line this page cannot read') ]), E('div', {}, [ _('It may still run. Change it in the text below.') ]), E('code', {}, [ line.trim() ]) ])
					]) ];

				return t ? [ E('div', { 'class': 'ae-task' + (t.on ? '' : ' off') }, [
					E('div', {}, [ E('strong', {}, [ nameOf(t.cmd) ]), E('div', {}, [ explain(t.f) + (t.on ? '' : ' ' + _('(off)')) ]), E('code', {}, [ t.f.join(' ') + ' ' + t.cmd ]) ]),
					E('button', { 'type': 'button', 'class': 'cbi-button', 'click': () => change(i, t.on ? '#' + line.trim() : line.replace(/^\s*#\s*/, ''), t.on ? _('Task turned off.') : _('Task turned on.')) }, [ t.on ? _('Turn off') : _('Turn on') ]),
					E('button', { 'type': 'button', 'class': 'cbi-button', 'click': () => edit(i, t) }, [ _('Change') ]),
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-remove', 'click': () => change(i, null, _('Task removed.')) }, [ _('Remove') ])
				]) ] : [];
			});

			list.replaceChildren(...(rows.length ? rows : [ E('div', { 'class': 'ae-sub' }, [ _('Nothing is scheduled.') ]) ]));
		};

		const adopt = (value) => {
			saved = text.value = value;
			editing = null;
			showList();
		};

		const commit = async (value, message, quiet) => {
			const before = saved;

			value = value.replace(/\r\n/g, '\n').trim() + '\n';
			busy = true;
			note?.remove();
			refresh();

			try {
				const current = await L.resolveDefault(fs.read(FILE), '') || '';

				if (current != before) {
					/* never overwrite what someone else changed; typed text stays */
					saved = current;
					editing = null;

					if (text.value == before)
						text.value = current;

					showList();
					note = ui.addTimeLimitedNotification(null, E('p', {}, [ _('The schedule was changed somewhere else, so nothing was saved. The list now shows the current one.') ]), 8000, 'warning');
					return;
				}

				await fs.write(FILE, value);
				adopt(value);
				await fs.exec('/etc/init.d/cron', [ 'reload' ]);

				note = ui.addTimeLimitedNotification(null, E('p', {}, [ message + ' ', quiet ? '' : E('button', {
					'type': 'button', 'class': 'cbi-button',
					'click': (ev) => { ev.currentTarget.disabled = true; if (saved == value) commit(before, _('Undone.'), true); }
				}, [ _('Undo') ]) ]), 10000, 'info');
			}
			catch (err) {
				note = ui.addNotification(null, E('p', {}, [ _('Could not save the schedule: %s').format(err.message) ]), 'danger');
			}
			finally {
				busy = false;
				refresh();
			}
		};

		const change = (i, line, message) => {
			const lines = saved.split('\n');

			lines.splice(i, 1, ...(line == null ? [] : [ line ]));
			return commit(lines.join('\n'), message);
		};

		const submit = () => {
			const r = build();

			if (r.error)
				return;

			if (editing != null)
				return change(editing.i, (editing.on ? '' : '#') + r.line, _('Task changed.'));

			return commit(saved.trimEnd() + '\n' + r.line, _('Task added.'));
		};

		/* keep a value the list does not offer, instead of quietly changing it */
		const pick = (sel, value, label) => {
			if (![ ...sel.options ].some((o) => o.value == value))
				sel.append(option([ value, label ]));

			sel.value = value;
		};

		const edit = (i, t) => {
			const s = toForm(t.f), svc = t.cmd.match(/^\/etc\/init\.d\/([\w.-]+) (reload|restart|start|stop)$/);

			editing = { i, on: t.on };
			what.value = ACTIONS.find((a) => a[2] == t.cmd)?.[0] || (svc ? 'service' : 'custom');

			if (svc) {
				pick(service, svc[1], svc[1]);
				verb.value = svc[2];
			}

			command.value = t.cmd;
			how.value = s.how;
			at.value = s.at || at.value;
			days.forEach((b, d) => press(b, !!s.days?.includes(d)));
			date.value = s.date || date.value;
			cron.value = t.f.join(' ');
			past.value = s.past || '0';

			if (s.how == 'hours')
				pick(hours, s.n, _('%d hours').format(s.n));
			if (s.how == 'minutes')
				pick(minutes, s.n, _('%d minutes').format(s.n));

			refresh();
			what.focus();
			what.scrollIntoView({ block: 'center' });
		};

		const node = E('div', { 'class': 'ae-cron' }, [
			E('h2', {}, [ _('Scheduled Tasks') ]),
			E('div', { 'class': 'ae-card' }, [ E('div', { 'class': 'ae-label' }, [ E('span', {}, [ _('Scheduled now') ]) ]), list ]),
			E('div', { 'class': 'ae-card' }, [
				E('div', { 'class': 'ae-label' }, [ heading, E('span', {}, [ _('Times use the router\'s clock') ]) ]),
				E('div', { 'class': 'ae-form' }, [ field(_('What to do'), what), parts.verb, parts.service, parts.command ]),
				E('div', { 'class': 'ae-form' }, [ field(_('How often'), how), parts.days, parts.date, parts.hours, parts.past, parts.minutes, parts.cron, parts.at ]),
				preview, hint,
				E('div', { 'class': 'ae-form' }, [ add, cancel ])
			]),
			E('details', { 'class': 'ae-card' }, [
				E('summary', {}, [ _('Edit as text (crontab)') ]), text, E('div', { 'class': 'ae-form' }, [ keep, drop ])
			])
		]);

		adopt(saved);
		refresh();

		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
