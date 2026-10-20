// What a screen reader would say, from a UI state's saved accessibility tree (tree-NNN.json) and Tab order
// (tab-NNN.json): an approximation of NVDA in browse mode, not a recording. The report's Screen reader section and
// readout.mjs both use it. Each line is what's heard for one thing on the page, with a problem when there is one.

const LANDMARKS = { banner: 'banner', navigation: 'navigation', main: 'main', contentinfo: 'content info', complementary: 'complementary', search: 'search', region: 'region', form: 'form' };
const SPOKEN = {
  link: 'link', button: 'button', checkbox: 'check box', radio: 'radio button', switch: 'switch', textbox: 'edit', searchbox: 'search edit',
  combobox: 'combo box', spinbutton: 'spin button', slider: 'slider', image: 'graphic', img: 'graphic', heading: 'heading', tab: 'tab',
  menuitem: 'menu item', menuitemcheckbox: 'menu item', menuitemradio: 'menu item', option: 'option', treeitem: 'tree view item',
  DateTime: 'edit', progressbar: 'progress bar', separator: 'separator', Iframe: 'frame', iframe: 'frame',
};
// Controls: heard by their name, which must not be empty.
const CONTROLS = new Set(['link', 'button', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'tab',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'DateTime']);
// Read as one line from their name: what's inside them isn't read again.
const LEAVES = new Set([...CONTROLS, 'heading', 'image', 'img', 'progressbar', 'separator', 'Iframe', 'iframe']);
const INLINE = new Set(['StaticText', 'LineBreak', 'strong', 'emphasis', 'mark', 'code', 'generic', 'none', 'LabelText', 'abbr', 'time', 'subscript', 'superscript']);
const SKIP = new Set(['ListMarker', 'InlineTextBox', 'MenuListPopup']);

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
// Icon names used as accessible names: "info-circle", "transfer-alt", or a lowercase icon word such as "trash" (a
// button named "Search" is fine; one named "search" took its icon's name).
const ICON_NAME = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const ICON_WORDS = new Set(['trash', 'ban', 'pencil', 'edit', 'plus', 'minus', 'close', 'x', 'search', 'filter', 'gear', 'cog', 'download',
  'upload', 'copy', 'eye', 'menu', 'refresh', 'check', 'info', 'home', 'calendar', 'kebab', 'ellipsis', 'chevron', 'caret', 'arrow', 'link',
  'external', 'mail', 'user', 'save', 'delete', 'more']);
const iconNamed = name => ICON_NAME.test(name) || ICON_WORDS.has(name);

function states(p = {}, role) {
  return [
    p.level && role === 'heading' ? `level ${p.level}` : null,
    p.checked === 'true' ? (role === 'switch' ? 'on' : 'checked') : p.checked === 'false' ? (role === 'switch' ? 'off' : 'not checked') : p.checked === 'mixed' ? 'half checked' : null,
    p.pressed === 'true' ? 'pressed' : p.pressed === 'false' ? 'not pressed' : null,
    p.selected === 'true' && role !== 'option' ? 'selected' : null,
    p.expanded === 'true' ? 'expanded' : p.expanded === 'false' ? 'collapsed' : null,
    p.haspopup && p.haspopup !== 'false' ? (p.haspopup === 'menu' || p.haspopup === 'true' ? 'submenu' : `opens ${p.haspopup}`) : null,
    p.required === 'true' ? 'required' : null,
    p.invalid && p.invalid !== 'false' ? 'invalid entry' : null,
    p.readonly === 'true' ? 'read only' : null,
    p.disabled === 'true' ? 'unavailable' : null,
  ].filter(Boolean);
}

/** One node as heard: "Save, button", "Project name, edit, required, DPTest". */
function spoken(n, role = SPOKEN[n.role]) {
  return [clean(n.name) || null, role, ...states(n.props ?? {}, n.role), n.value != null ? clean(n.value) : null, n.description ? clean(n.description) : null].filter(Boolean).join(', ');
}

/** What's wrong with how a node is heard, or null. `shown` is its visible text, when known. */
function problem(n, shown) {
  const name = clean(n.name);
  if (CONTROLS.has(n.role) && !name) return `no name: heard only as “${SPOKEN[n.role]}”`;
  if (n.role === 'heading' && !name) return 'empty heading';
  if ((n.role === 'button' || n.role === 'link') && iconNamed(name)) return `named by its icon: heard as “${name}”`;
  if (shown && name && n.nameFrom === 'aria-label' && !name.toLowerCase().includes(shown.toLowerCase()))
    return `heard as “${name}”, but it shows “${shown}”`;
  return null;
}

/** The reading order: [{ depth, text, problem }], in the order the down arrow reaches things. */
export function readingOrder(nodes) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const kids = n => (n.children ?? []).map(id => byId.get(id)).filter(Boolean);
  const text = n => n.role === 'StaticText' ? clean(n.name) : kids(n).map(text).filter(Boolean).join(' ');
  const inlineOnly = n => kids(n).every(k => INLINE.has(k.role) && inlineOnly(k));
  const lines = [];
  const say = (depth, line, why = null) => { if (line) lines.push({ depth, text: line, problem: why }); };


  // Children in order, with each run of text side by side ("©", "2026", "The Trustees of") read as one line.
  function walkAll(list, depth) {
    let run = [];
    const flush = () => { if (run.length) say(depth, run.map(text).filter(Boolean).join(' ')); run = []; };
    for (const k of list) {
      if (k.role === 'StaticText' || (INLINE.has(k.role) && k.role !== 'LabelText' && kids(k).length && inlineOnly(k))) run.push(k);
      else { flush(); walk(k, depth); }
    }
    flush();
  }
  const rows = table => kids(table).flatMap(k => k.role === 'row' ? [k] : k.role === 'rowgroup' ? kids(k).filter(r => r.role === 'row') : []);
  function walk(n, depth) {
    if (SKIP.has(n.role)) return;
    const name = clean(n.name);
    if (n.role === 'StaticText') return say(depth, name);
    // An image with no name (an icon's SVG): screen readers pass over it. One that needs a name fails axe's own rules.
    if ((n.role === 'image' || n.role === 'img') && !name) return;
    if (LEAVES.has(n.role)) return say(depth, spoken(n), problem(n, LEAVES.has(n.role) && CONTROLS.has(n.role) ? text(n) : null));
    if (LANDMARKS[n.role] && (name || !['region', 'form'].includes(n.role))) {
      say(depth, `${name ? name + ' ' : ''}${LANDMARKS[n.role]} landmark`);
      return walkAll(kids(n), depth + 1);
    }
    if (n.role === 'list' || n.role === 'listbox') {
      say(depth, `${name ? name + ', ' : ''}list with ${kids(n).filter(k => k.role === 'listitem' || k.role === 'option').length} items`);
      return walkAll(kids(n), depth + 1);
    }
    if (n.role === 'table' || n.role === 'grid' || n.role === 'treegrid') {
      const all = rows(n);
      const cols = Math.max(0, ...all.map(r => kids(r).length));
      say(depth, `${name ? name + ', ' : ''}table with ${all.length} rows and ${cols} columns`);
      for (const r of all) {
        const cells = kids(r);
        const header = cells.length && cells.every(c => c.role === 'columnheader');
        const parts = cells.map(c => {
          const inner = kids(c).filter(k => LEAVES.has(k.role) || kids(k).some(g => LEAVES.has(g.role)));
          return clean(c.name) || text(c) || (inner.length ? '' : 'blank');
        });
        say(depth + 1, `${header ? 'column headers: ' : 'row: '}${parts.join(' | ')}`);
        // Controls in cells are read as themselves too: a row's buttons are what a user acts on.
        for (const c of cells) for (const k of kids(c)) if (!INLINE.has(k.role)) walk(k, depth + 2);
      }
      return;
    }
    if (n.role === 'dialog' || n.role === 'alertdialog') {
      say(depth, `${name ? name + ' ' : ''}${n.role === 'alertdialog' ? 'alert dialog' : 'dialog'}`, name ? null : 'dialog with no name');
      return walkAll(kids(n), depth + 1);
    }
    if (n.role === 'alert') { say(depth, 'alert'); return walkAll(kids(n), depth + 1); }
    if (n.role === 'group' && name) { say(depth, `${name} grouping`); return walkAll(kids(n), depth + 1); }
    // Text containers (a paragraph, a label, a legend): one line, as the down arrow reads it.
    if (kids(n).length && inlineOnly(n)) return say(depth, text(n));
    walkAll(kids(n), depth);
  }
  const root = nodes.find(n => !n.parent) ?? nodes[0];
  if (root) walkAll(root.role === 'RootWebArea' ? kids(root) : [root], 0);
  return lines;
}

/**
 * The Tab order: [{ text, problem }], what's heard at each stop. The reading order needs no such check: the saved tree
 * leaves out what's hidden from screen readers (aria-hidden on an element or any parent), as screen readers do.
 */
export function tabOrder(stops) {
  return stops.map(n => {
    const name = clean(n.name);
    if (n.ariaHidden || n.ignored?.some(r => r === 'ariaHiddenElement' || r === 'ariaHiddenSubtree'))
      return { text: `(hidden) ${spoken(n, SPOKEN[n.role] ?? n.role)}`, problem: 'focusable inside aria-hidden (on it or a parent): Tab reaches it, but screen readers are told to skip it, so what they say is unreliable' };
    if (n.ignored) return { text: `(hidden) ${spoken(n, SPOKEN[n.role] ?? n.role)}`, problem: `focusable, but left out of the accessibility tree (${n.ignored.join(', ') || 'ignored'})` };
    if (['generic', 'none', 'presentation', 'unknown'].includes(n.role))
      return name
        ? { text: name, problem: `focusable, but it has no role: heard as “${name}”, with no hint that it's a control` }
        : { text: '(nothing)', problem: 'focusable, but it has no role or name: heard as nothing' };
    return { text: spoken(n, SPOKEN[n.role] ?? (LANDMARKS[n.role] ? LANDMARKS[n.role] + ' landmark' : n.role)), problem: problem(n, null) };
  });
}
