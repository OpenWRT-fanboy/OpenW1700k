'use strict';
'require baseclass';

/* Aether theme: the movable tiles of the Overview. Order and hidden tiles are
 * kept in this browser; nothing is written to the router.
 *
 * A tile has a natural width in 24ths of the page. Tiles are packed into rows
 * in their order, and every row is then stretched to the full width, so any
 * order gives a layout without holes. */

const KEY = 'aether.overview.layout';
const COLS = 24;

function load() {
	try {
		const l = JSON.parse(localStorage.getItem(KEY)), list = (x) => Array.isArray(x) ? x.filter((i) => typeof i == 'string') : [];

		return { order: list(l?.order), hidden: list(l?.hidden) };
	}
	catch (e) { return { order: [], hidden: [] }; }
}

return baseclass.extend({
	/* tiles: [ { id, name, size, node, hidden } ] in their default order.
	 * changed() runs after tiles got a new size or came back into view. */
	create(tiles, changed) {
		const saved = load();

		this.tiles = tiles;
		this.changed = changed;
		this.empty = new Set();
		this.hidden = new Set(saved.hidden);
		for (const t of tiles)
			if (t.hidden && !saved.order.includes(t.id))
				this.hidden.add(t.id);
		this.order = this.complete(saved.order);

		for (const t of tiles) {
			t.node.setAttribute('data-tile', t.id);
			t.node.append(t.cover = this.cover(t));
		}

		this.grid = E('div', { 'class': 'ae-tiles' });
		this.tray = E('span', { 'class': 'ae-tray' });
		this.bar = E('div', { 'class': 'ae-editbar', 'hidden': '' }, [
			E('span', {}, [ _('Drag a tile by its name to move it. The layout is kept in this browser.') ]),
			this.tray,
			E('button', { 'type': 'button', 'class': 'cbi-button', 'click': () => this.reset() }, [ _('Reset') ]),
			E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-save', 'click': () => this.edit(false) }, [ _('Done') ])
		]);
		this.button = E('button', {
			'type': 'button', 'class': 'ae-mode ae-edit', 'title': _('Edit layout'), 'aria-label': _('Edit layout'), 'aria-pressed': 'false',
			'click': () => this.edit(!this.editing)
		});
		this.button.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z"/></svg>';
		document.querySelector('#ae-mode')?.before(this.button);
		document.addEventListener('keydown', (ev) => {
			if (ev.key == 'Escape' && this.editing)
				this.drag ? this.drop(false) : this.edit(false);
		});

		this.commit();

		return E('div', {}, [ this.bar, this.grid ]);
	},

	/* a saved order, without tiles that no longer exist and with new ones
	 * placed after the tile they follow by default */
	complete(order) {
		const ids = this.tiles.map((t) => t.id), out = [ ...new Set(order) ].filter((id) => ids.includes(id));

		ids.forEach((id, i) => {
			if (!out.includes(id))
				out.splice(i ? out.indexOf(ids[i - 1]) + 1 : 0, 0, id);
		});

		return out;
	},

	get(id) {
		return this.tiles.find((t) => t.id == id);
	},

	shown() {
		return this.order.filter((id) => !this.hidden.has(id) && !this.empty.has(id)).map((id) => this.get(id));
	},

	/* a tile with nothing to show on this router takes no space */
	setEmpty(id, on) {
		if (this.empty.has(id) == on)
			return;

		this.empty[on ? 'add' : 'delete'](id);

		if (this.drag)
			this.arrange();
		else
			this.commit();
	},

	/* update a tile's natural width when its content grows or shrinks */
	setSize(id, size, glide) {
		const t = this.get(id);

		if (!t || t.size == size)
			return;

		t.size = size;

		if (this.hidden.has(id) || this.empty.has(id))
			return;

		if (this.drag)
			this.arrange();
		else
			this.commit(glide);
	},

	/* width and position of every tile; the document order stays as it is */
	arrange(glide) {
		const list = this.shown(), rows = [];
		const still = !glide || matchMedia('(prefers-reduced-motion: reduce)').matches;
		const from = still ? null : new Map(list.map((t) => [ t, t.node.getBoundingClientRect() ]));
		let room = 0;

		for (const t of this.tiles)
			t.node.hidden = !list.includes(t);

		list.forEach((t, i) => {
			t.node.style.order = i;

			if (t.size > room) {
				rows.push([]);
				room = COLS;
			}

			rows[rows.length - 1].push(t);
			room -= t.size;
		});

		for (const row of rows) {
			const fixed = row.filter((t) => t.fit).reduce((n, t) => n + t.size, 0);
			const flex = row.filter((t) => !t.fit).reduce((n, t) => n + t.size, 0);
			const spare = Math.max(0, COLS - fixed);
			let at = 0, used = 0;

			for (const t of row) {
				if (t.fit) {
					t.node.style.setProperty('--span', Math.min(COLS, t.size));
				}
				else {
					at += t.size;

					const end = Math.round(at / flex * spare);

					t.node.style.setProperty('--span', end - used);
					used = end;
				}
			}
		}

		/* two columns on narrow screens: small tiles pair up, an odd one out
		 * and every larger tile take the full width */
		for (let i = 0; i < list.length; i++) {
			const pair = list[i].size <= 6 && list[i + 1]?.size <= 6;

			list[i].node.style.setProperty('--half', pair ? 1 : 2);

			if (pair)
				list[++i].node.style.setProperty('--half', 1);
		}

		if (from)
			for (const [ t, a ] of from) {
				if (t == this.drag?.tile)
					continue;

				t.node.getAnimations().forEach((x) => x.cancel());

				const b = t.node.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;

				if (dx || dy)
					t.node.animate([ { transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' } ], { duration: 190, easing: 'ease-out' });
			}

		this.changed();
	},

	/* arrange, then put the document in the same order for the Tab key and
	 * for screen readers */
	commit(glide) {
		this.arrange(glide);

		const want = [ ...this.shown(), ...this.tiles.filter((t) => t.node.hidden) ].map((t) => t.node);

		if (want.some((n, i) => this.grid.children[i] != n))
			this.grid.append(...want);

		this.tray.replaceChildren(...this.order.filter((id) => this.hidden.has(id) && !this.empty.has(id)).map((id) => {
			const name = this.get(id).name;

			return E('button', {
				'type': 'button', 'class': 'ae-motion', 'aria-label': _('Show %s').format(name),
				'click': () => { this.hidden.delete(id); this.save(); this.commit(true); }
			}, [ '+ ' + name ]);
		}));
	},

	save() {
		try { localStorage.setItem(KEY, JSON.stringify({ order: this.order, hidden: [ ...this.hidden ] })); }
		catch (e) { /* storage unavailable: applies to this page only */ }
	},

	reset() {
		try { localStorage.removeItem(KEY); }
		catch (e) { /* nothing was saved */ }

		this.order = this.complete([]);
		this.hidden = new Set(this.tiles.filter((t) => t.hidden).map((t) => t.id));
		this.commit(true);
	},

	edit(on) {
		if (this.drag)
			this.drop(true);

		this.editing = on;
		this.bar.hidden = !on;
		this.grid.classList.toggle('editing', on);
		this.button.setAttribute('aria-pressed', on ? 'true' : 'false');

		if (!on)
			this.button.focus({ preventScroll: true });
	},

	/* lies over a tile while editing, so nothing under it gets clicked */
	cover(t) {
		const step = (n) => (ev) => {
			const list = this.shown(), to = list[list.indexOf(t) + n], btn = ev.currentTarget;

			if (!to)
				return;

			this.place(t, to, n > 0);
			this.save();
			this.commit(true);
			btn.focus();
		};
		const button = (text, label, click) => E('button', { 'type': 'button', 'title': label, 'aria-label': label, 'click': click }, [ text ]);

		return E('div', {
			'class': 'ae-cover',
			'pointerdown': (ev) => this.grab(ev, t),
			'pointermove': (ev) => { if (this.drag) this.move(ev.clientX, ev.clientY); },
			'pointerup': () => this.drop(true),
			'pointercancel': () => this.drop(false)
		}, [
			E('div', {}, [
				E('span', { 'class': 'ae-grip' }, [ '⠿ ' + t.name ]),
				button('‹', _('Move %s earlier').format(t.name), step(-1)),
				button('›', _('Move %s later').format(t.name), step(1)),
				button('×', _('Hide %s').format(t.name), () => {
					this.hidden.add(t.id);
					this.save();
					this.commit(true);
					this.tray.lastChild?.focus({ preventScroll: true });
				})
			])
		]);
	},

	place(t, target, after) {
		this.order.splice(this.order.indexOf(t.id), 1);
		this.order.splice(this.order.indexOf(target.id) + (after ? 1 : 0), 0, t.id);
	},

	/* a finger drags by the name only, so the page can still be scrolled */
	grab(ev, t) {
		if (this.drag || ev.button || ev.target.closest('button') || (ev.pointerType == 'touch' && !ev.target.closest('.ae-grip')))
			return;

		ev.preventDefault();
		t.cover.setPointerCapture(ev.pointerId);

		const r = t.node.getBoundingClientRect();

		this.drag = { tile: t, before: this.order.slice(), gx: ev.clientX - r.left, gy: ev.clientY - r.top, last: null };
		t.node.classList.add('dragging');
		this.move(ev.clientX, ev.clientY);

		/* near the top or bottom edge the page scrolls along */
		const roll = () => {
			if (!this.drag)
				return;

			const { y } = this.drag, low = innerHeight - 70;
			const by = y < 110 ? (y - 110) / 7 : y > low ? (y - low) / 7 : 0;

			if (by) {
				scrollBy(0, by);
				this.move(this.drag.x, y);
			}

			requestAnimationFrame(roll);
		};

		requestAnimationFrame(roll);
	},

	move(x, y) {
		const d = this.drag, n = d.tile.node, g = this.grid.getBoundingClientRect();
		const inside = (t) => {
			const e = t.node, l = g.left + e.offsetLeft, u = g.top + e.offsetTop;
			return x >= l && x < l + e.offsetWidth && y >= u && y < u + e.offsetHeight;
		};

		d.x = x;
		d.y = y;

		const list = this.shown(), over = list.find(inside);

		/* one swap per tile entered, so unequal sizes cannot trade places
		 * back and forth under a resting pointer */
		if (over == d.tile)
			d.last = null;
		else if (over && over != d.last) {
			d.last = over;
			this.place(d.tile, over, list.indexOf(over) > list.indexOf(d.tile));
			this.arrange(true);
		}

		const h = this.grid.getBoundingClientRect();

		n.style.transform = 'translate(%dpx,%dpx)'.format(
			x - h.left - n.offsetLeft - Math.min(d.gx, n.offsetWidth - 24), y - h.top - n.offsetTop - Math.min(d.gy, n.offsetHeight - 12));
	},

	drop(keep) {
		const d = this.drag;

		if (!d)
			return;

		const a = d.tile.node.getBoundingClientRect();

		this.drag = null;
		d.tile.node.style.transform = '';

		if (keep)
			this.save();
		else
			this.order = d.before;

		this.commit();

		const b = d.tile.node.getBoundingClientRect();

		d.tile.node.classList.remove('dragging');

		if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
			d.tile.node.animate([ { transform: `translate(${a.left - b.left}px,${a.top - b.top}px)` }, { transform: 'none' } ], { duration: 160, easing: 'ease-out' });
	}
});
