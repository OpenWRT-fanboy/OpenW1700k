'use strict';
'require baseclass';
'require ui';

/* Aether theme: sidebar, tabs, mobile drawer and quick-jump palette.
 * Derived from menu-bootstrap.js, Apache-2.0. */

const OPEN_KEY = 'aether.menu.open';

function readOpen() {
	try { return JSON.parse(localStorage.getItem(OPEN_KEY)) || []; }
	catch (e) { return []; }
}

function writeOpen(names) {
	try { localStorage.setItem(OPEN_KEY, JSON.stringify(names)); }
	catch (e) { /* storage unavailable: menu just forgets */ }
}

/* The header applies the saved choice before the page is drawn; this is the
 * button that changes it. Remembered per browser, dark until chosen. */
const MODE_KEY = 'aether.mode';

function bindMode() {
	const root = document.documentElement, btn = document.querySelector('#ae-mode');
	const isDark = () => root.getAttribute('data-darkmode') == 'true';
	const label = () => {
		btn.title = isDark() ? _('Switch to light mode') : _('Switch to dark mode');
		btn.setAttribute('aria-label', btn.title);
	};
	const apply = (dark) => {
		root.setAttribute('data-darkmode', dark ? 'true' : 'false');
		document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--ae-bg').trim();
		label();
		document.dispatchEvent(new CustomEvent('aether-mode'));
	};

	btn.addEventListener('click', () => {
		const dark = !isDark();

		try { localStorage.setItem(MODE_KEY, dark ? 'dark' : 'light'); }
		catch (e) { /* storage unavailable: applies to this page only */ }

		apply(dark);
	});

	/* other open tabs follow */
	window.addEventListener('storage', (ev) => {
		if (ev.key == MODE_KEY && (ev.newValue == 'light') == isDark())
			apply(ev.newValue != 'light');
	});

	label();
}

return baseclass.extend({
	__init__() {
		this.entries = [];
		bindMode();
		this.bindDrawer();
		ui.menu.load().then((tree) => this.render(tree));
	},

	render(tree) {
		let node = tree, url = '';

		this.renderModeMenu(tree);

		if (L.env.dispatchpath.length >= 3) {
			for (let i = 0; i < 3 && node; i++) {
				node = node.children?.[L.env.dispatchpath[i]];
				url = url + (url ? '/' : '') + L.env.dispatchpath[i];
			}

			if (node)
				this.renderTabMenu(node, url);
		}

		this.bindPalette();

		const page = L.env.dispatchpath.join('/');

		if (page == 'admin/status/overview')
			L.require('aether-dash').catch((e) => console.error('aether-dash', e));
		else if (page == 'admin/network/sqm')
			L.require('aether-sqm').catch((e) => console.error('aether-sqm', e));
		else if (page == 'admin/status/channel_analysis')
			L.require('aether-channel').catch((e) => console.error('aether-channel', e));
	},

	renderTabMenu(tree, url, level) {
		const container = document.querySelector('#tabmenu');
		const ul = E('ul', { 'class': 'tabs' });
		let activeNode = null;

		ui.menu.getChildren(tree).forEach((child) => {
			const isActive = (L.env.dispatchpath[3 + (level || 0)] == child.name);

			ul.appendChild(E('li', { 'class': 'tabmenu-item-%s%s'.format(child.name, isActive ? ' active' : '') }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));

			if (isActive)
				activeNode = child;
		});

		if (!ul.children.length)
			return;

		container.appendChild(ul);
		container.style.display = '';

		if (activeNode)
			this.renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);
	},

	renderModeMenu(tree) {
		const ul = document.querySelector('#modemenu');

		ui.menu.getChildren(tree).forEach((child, index) => {
			const isActive = L.env.requestpath.length
				? child.name === L.env.requestpath[0]
				: index === 0;

			ul.appendChild(E('li', { 'class': isActive ? 'active' : '' }, [
				E('a', { 'href': L.url(child.name) }, [ _(child.title) ])
			]));

			if (isActive)
				this.renderMainMenu(child, child.name);
		});

		if (ul.children.length > 1)
			ul.style.display = '';
	},

	renderMainMenu(tree, url) {
		const nav = document.querySelector('#topmenu');
		const open = readOpen();

		ui.menu.getChildren(tree).forEach((group) => {
			const groupUrl = url + '/' + group.name;
			const children = ui.menu.getChildren(group);
			const isActive = L.env.dispatchpath[1] == group.name;

			if (!children.length) {
				nav.appendChild(E('a', {
					'class': 'ae-nav ae-single' + (isActive ? ' active' : ''),
					'data-name': group.name,
					'href': L.url(groupUrl)
				}, [ _(group.title) ]));
				this.entries.push({ label: _(group.title), href: L.url(groupUrl) });
				return;
			}

			const expanded = isActive || open.includes(group.name);
			const list = E('ul', {}, children.map((child) => {
				const active = isActive && L.env.dispatchpath[2] == child.name;
				const childUrl = groupUrl + '/' + child.name;

				this.collect(child, childUrl, [ _(group.title) ]);

				return E('li', {}, [
					E('a', Object.assign({
						'class': 'ae-nav' + (active ? ' active' : ''),
						'href': L.url(childUrl)
					}, active ? { 'aria-current': 'page' } : {}), [ _(child.title) ])
				]);
			}));

			const section = E('div', {
				'class': 'ae-group' + (expanded ? ' open' : '') + (isActive ? ' current' : '')
			}, [
				E('button', {
					'type': 'button',
					'aria-expanded': expanded ? 'true' : 'false',
					'click': (ev) => {
						const on = section.classList.toggle('open');
						ev.currentTarget.setAttribute('aria-expanded', on ? 'true' : 'false');
						writeOpen(readOpen().filter((n) => n != group.name).concat(on ? [ group.name ] : []));
					}
				}, [ _(group.title) ]),
				list
			]);

			nav.appendChild(section);
		});
	},

	/* flatten a menu branch, including its tabs, for the palette */
	collect(node, url, trail) {
		const path = trail.concat(_(node.title));

		this.entries.push({ label: path.join(' › '), href: L.url(url) });

		if (path.length < 4)
			ui.menu.getChildren(node).forEach((c) => this.collect(c, url + '/' + c.name, path));
	},

	bindDrawer() {
		const burger = document.querySelector('#ae-burger');
		const toggle = (on) => {
			document.body.classList.toggle('ae-drawer', on);
			burger.setAttribute('aria-expanded', on ? 'true' : 'false');
		};

		burger.addEventListener('click', () => toggle(!document.body.classList.contains('ae-drawer')));
		document.querySelector('#ae-scrim').addEventListener('click', () => toggle(false));
		document.addEventListener('keydown', (ev) => {
			if (ev.key == 'Escape')
				toggle(false);
		});
	},

	bindPalette() {
		const input = E('input', {
			'type': 'text',
			'placeholder': _('Jump to a page…'),
			'autocomplete': 'off',
			'spellcheck': 'false',
			'aria-label': _('Jump to a page')
		});
		const list = E('div', { 'class': 'ae-pal-list' });
		const box = E('div', { 'class': 'ae-pal', 'role': 'dialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'ae-pal-box' }, [ input, list ])
		]);
		let selected = 0, lastFocus = null;

		const mark = () => {
			Array.from(list.children).forEach((n, i) => n.classList.toggle('sel', i == selected));
			list.children[selected]?.scrollIntoView({ block: 'nearest' });
		};

		const fill = () => {
			const words = input.value.toLowerCase().split(/\s+/).filter((w) => w);
			const hits = this.entries.filter((e) => words.every((w) => e.label.toLowerCase().includes(w)));

			selected = 0;
			list.replaceChildren(...(hits.length
				? hits.map((e) => E('a', { 'href': e.href, 'tabindex': '-1' }, [ e.label ]))
				: [ E('em', {}, [ _('No entries available') ]) ]));
			mark();
		};

		const show = (on) => {
			if (on == box.classList.contains('open'))
				return;

			box.classList.toggle('open', on);

			if (on) {
				lastFocus = document.activeElement;
				input.value = '';
				fill();
				input.focus();
			}
			else {
				lastFocus?.focus?.();
			}
		};

		document.body.appendChild(box);
		document.querySelector('#ae-jump').addEventListener('click', () => show(true));
		input.addEventListener('input', fill);
		box.addEventListener('mousedown', (ev) => { if (ev.target == box) show(false); });

		document.addEventListener('keydown', (ev) => {
			if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() == 'k') {
				ev.preventDefault();
				show(!box.classList.contains('open'));
				return;
			}

			if (!box.classList.contains('open'))
				return;

			const n = list.querySelectorAll('a').length;

			switch (ev.key) {
			case 'Escape':
				show(false);
				break;

			case 'ArrowDown':
			case 'ArrowUp':
				ev.preventDefault();
				if (n)
					selected = (selected + (ev.key == 'ArrowDown' ? 1 : n - 1)) % n;
				mark();
				break;

			case 'Enter':
				ev.preventDefault();
				list.querySelectorAll('a')[selected]?.click();
				break;

			case 'Tab':
				ev.preventDefault();
				break;
			}
		});
	}
});
