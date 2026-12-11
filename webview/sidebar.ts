// Runs inside the Annotations sidebar webview. Renders what the extension host sends and posts user actions back.
// Only types are imported, so this compiles to one self-contained script.
import type { Color } from '../src/core/model';
import type { Entry, EntryAction, Form, FromView, Snapshot, ToView } from '../src/protocol';

interface FilterState {
  query: string;
  scope: string;
  category: string;
  tag: string;
  status: string;
}

declare function acquireVsCodeApi(): {
  postMessage(message: FromView): void;
  getState(): FilterState | undefined;
  setState(state: FilterState): void;
};

const api = acquireVsCodeApi();

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Browse view
const browseView = byId('browse');
const searchInput = byId<HTMLInputElement>('search');
const scopeSelect = byId<HTMLSelectElement>('scope');
const scopeLabel = byId('scope-label');
const categoryFilter = byId<HTMLSelectElement>('category-filter');
const tagFilter = byId<HTMLSelectElement>('tag-filter');
const statusFilter = byId<HTMLSelectElement>('status-filter');
const summary = byId('summary');
const entryList = byId('entries');

// Annotation form
const formView = byId<HTMLFormElement>('annotation-form');
const noteInput = byId<HTMLTextAreaElement>('note');
const categorySelect = byId<HTMLSelectElement>('category');
const tagsInput = byId<HTMLInputElement>('tags');
const swatchGroup = byId('swatches');
const formError = byId('form-error');
const saveButton = byId<HTMLButtonElement>('save');
const deleteButton = byId<HTMLButtonElement>('delete');

let snapshot: Snapshot | undefined;
let activeForm: Form | undefined;
let focusBeforeForm: HTMLElement | undefined;
const filters: FilterState = api.getState() ?? { query: '', scope: '', category: '', tag: '', status: '' };
searchInput.value = filters.query;
statusFilter.value = filters.status;

/** Replaces a select's options, keeping `selected` when it is still available. */
function fillSelect(
  select: HTMLSelectElement,
  emptyLabel: string,
  items: [value: string, label: string][],
  selected: string,
): void {
  select.replaceChildren(new Option(emptyLabel, ''), ...items.map(([value, label]) => new Option(label, value)));
  select.value = items.some(([value]) => value === selected) ? selected : '';
}

function colorLabel(color: Color): string {
  return color[0].toUpperCase() + color.slice(1);
}

/** Sets the swatch variables that `sidebar.css` turns into a theme-aware `--swatch` color. */
function applySwatch(node: HTMLElement, color: Color): void {
  const shade = snapshot?.colors.find(({ name }) => name === color);
  if (!shade) return;
  node.style.setProperty('--swatch-light', shade.light);
  node.style.setProperty('--swatch-dark', shade.dark);
}

// Browse view

function actionButton(type: EntryAction, entry: Entry, text: string, label: string): HTMLButtonElement {
  const button = create('button', 'text-button', text);
  button.type = 'button';
  button.dataset.action = type;
  button.dataset.id = entry.id;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => api.postMessage({ type, id: entry.id }));
  return button;
}

function entryItem(entry: Entry): HTMLLIElement {
  const dot = create('span', 'dot');
  dot.setAttribute('aria-hidden', 'true');
  applySwatch(dot, entry.color);
  const location = entry.detached ? 'Detached' : `L${entry.line}`;
  const jumpLabel = entry.detached ? `${entry.file}, detached annotation` : `Go to ${entry.file}, line ${entry.line}`;
  const jump = actionButton('jump', entry, '', jumpLabel);
  jump.className = 'jump';
  jump.title = entry.detached ?? `${entry.file}, line ${entry.line}`;
  jump.append(dot, create('span', 'path', entry.file), create('span', 'line', location));

  const excerpt = create('p', entry.note ? 'note-excerpt' : 'code-excerpt', entry.note || entry.excerpt);

  const labels = create('div', 'labels');
  // Name the scope only when entries from several scopes are listed together.
  const showScope = !filters.scope && (snapshot?.scopes.length ?? 0) > 1;
  const scopeName = showScope ? snapshot?.scopes.find(({ key }) => key === entry.scope)?.label : undefined;
  for (const text of [scopeName, entry.category, ...entry.tags.map((tag) => `#${tag}`)]) {
    if (text) labels.append(create('span', 'label', text));
  }
  const detail = create('div', 'entry-detail');
  detail.append(labels, actionButton('edit', entry, 'Edit', `Edit annotation in ${entry.file}`));
  if (entry.detached) {
    detail.append(actionButton('reattach', entry, 'Reattach', `Reattach annotation in ${entry.file}`));
  }
  detail.append(actionButton('delete', entry, 'Delete', `Delete annotation in ${entry.file}`));

  const item = document.createElement('li');
  item.append(jump, excerpt, detail);
  return item;
}

function matchesFilters(entry: Entry, terms: string[]): boolean {
  if (filters.category && entry.category !== filters.category) return false;
  if (filters.tag && !entry.tags.includes(filters.tag)) return false;
  if (filters.status && (entry.detached ? 'detached' : 'attached') !== filters.status) return false;
  // `#tag` also matches a search for the bare tag.
  const searchable = [entry.file, entry.note, entry.category, entry.excerpt, ...entry.tags.map((tag) => `#${tag}`)];
  const haystack = searchable.join(' ').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function summaryText(current: Snapshot, shown: number, inScope: number): string {
  let text: string;
  if (current.loading) text = 'Loading annotations…';
  else if (current.problem) text = current.problem;
  else if (!current.scopes.length) text = 'Open a file or folder to start annotating.';
  else if (!inScope) text = 'Select code to add a highlight or note from the Mark My Code context menu.';
  else if (!shown) text = 'No annotations match your search or filters.';
  else text = `${shown} annotation${shown === 1 ? '' : 's'}`;
  return current.hidden ? `${text} · Editor annotations hidden` : text;
}

/** Rendering replaces the entry buttons. Moves focus to the new copy of the button that had it. */
function restoreFocus(previous: DOMStringMap): void {
  if (!previous.id || !previous.action) return;
  const buttons = entryList.querySelectorAll<HTMLButtonElement>('button[data-id]');
  [...buttons].find(({ dataset }) => dataset.id === previous.id && dataset.action === previous.action)?.focus();
}

function renderBrowse(): void {
  if (!snapshot) return;
  const { scopes, entries, categories } = snapshot;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset : {};

  fillSelect(
    scopeSelect,
    'All repositories and folders',
    scopes.map(({ key, label }) => [key, label]),
    filters.scope,
  );
  scopeSelect.hidden = scopes.length < 2;
  scopeLabel.hidden = scopes.length !== 1;
  scopeLabel.textContent = scopes[0]?.label ?? '';
  scopeLabel.title = scopes[0]?.description ?? '';
  filters.scope = scopeSelect.hidden ? '' : scopeSelect.value;

  const inScope = entries.filter((entry) => !filters.scope || entry.scope === filters.scope);
  const tags = [...new Set(inScope.flatMap((entry) => entry.tags))].sort((a, b) => a.localeCompare(b));
  fillSelect(
    categoryFilter,
    'Any category',
    categories.map((value) => [value, value]),
    filters.category,
  );
  fillSelect(
    tagFilter,
    'Any tag',
    tags.map((tag) => [tag, `#${tag}`]),
    filters.tag,
  );
  filters.category = categoryFilter.value;
  filters.tag = tagFilter.value;
  api.setState(filters);

  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = inScope.filter((entry) => matchesFilters(entry, terms));
  entryList.replaceChildren(...shown.map(entryItem));
  restoreFocus(focused);
  summary.textContent = summaryText(snapshot, shown.length, inScope.length);
}

// Annotation form

function renderSwatches(selected: Color): void {
  swatchGroup.replaceChildren(
    ...(snapshot?.colors ?? []).map(({ name }) => {
      const label = create('label', 'swatch');
      label.title = colorLabel(name);
      applySwatch(label, name);
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'color';
      radio.value = name;
      radio.checked = name === selected;
      radio.setAttribute('aria-label', label.title);
      label.append(radio, document.createElement('span'));
      return label;
    }),
  );
}

/** Applies changed color settings to the open form without resetting the user's choice. */
function updateSwatchColors(): void {
  for (const radio of swatchGroup.querySelectorAll<HTMLInputElement>('input[name="color"]')) {
    if (radio.parentElement) applySwatch(radio.parentElement, radio.value as Color);
  }
}

function setFormBusy(busy: boolean): void {
  saveButton.disabled = busy;
  deleteButton.disabled = busy;
}

function showForm(form: Form): void {
  if (activeForm?.token === form.token) return;
  focusBeforeForm = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  activeForm = form;
  byId('form-title').textContent = form.title;
  byId('form-location').textContent = form.location;
  byId('form-excerpt').textContent = form.excerpt;
  noteInput.value = form.note;
  noteInput.required = !form.editing;
  tagsInput.value = form.tags.join(', ');
  fillSelect(
    categorySelect,
    'No category',
    (snapshot?.categories ?? []).map((value) => [value, value]),
    form.category,
  );
  renderSwatches(form.color);
  deleteButton.hidden = !form.editing;
  setFormBusy(false);
  formError.hidden = true;
  browseView.hidden = true;
  formView.hidden = false;
  noteInput.focus();
}

function hideForm(token: string): void {
  if (activeForm?.token !== token) return;
  activeForm = undefined;
  formView.hidden = true;
  browseView.hidden = false;
  (focusBeforeForm?.isConnected ? focusBeforeForm : searchInput).focus();
}

function cancelForm(): void {
  if (activeForm) api.postMessage({ type: 'cancel', token: activeForm.token });
}

// Events

searchInput.addEventListener('input', () => {
  filters.query = searchInput.value;
  renderBrowse();
});

const filterSelects = [
  [scopeSelect, 'scope'],
  [categoryFilter, 'category'],
  [tagFilter, 'tag'],
  [statusFilter, 'status'],
] as const;
for (const [select, key] of filterSelects) {
  select.addEventListener('change', () => {
    filters[key] = select.value;
    renderBrowse();
  });
}

formView.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!activeForm || saveButton.disabled) return;
  const color = formView.querySelector<HTMLInputElement>('input[name="color"]:checked')?.value ?? activeForm.color;
  formError.hidden = true;
  setFormBusy(true);
  api.postMessage({
    type: 'save',
    token: activeForm.token,
    note: noteInput.value,
    color,
    category: categorySelect.value,
    tags: tagsInput.value,
  });
});

byId('cancel').addEventListener('click', cancelForm);

deleteButton.addEventListener('click', () => {
  if (!activeForm) return;
  setFormBusy(true);
  api.postMessage({ type: 'delete', token: activeForm.token });
});

formView.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') cancelForm();
  // Ctrl+Enter or Cmd+Enter saves from any field.
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    formView.requestSubmit();
  }
});

window.addEventListener('message', ({ data }: MessageEvent<ToView>) => {
  switch (data.type) {
    case 'snapshot':
      snapshot = data.snapshot;
      renderBrowse();
      if (activeForm) updateSwatchColors();
      break;
    case 'form':
      showForm(data.form);
      break;
    case 'closeForm':
      hideForm(data.token);
      break;
    case 'formError':
      if (activeForm?.token !== data.token) break;
      formError.textContent = data.message;
      formError.hidden = !data.message;
      setFormBusy(false);
      break;
  }
});

api.postMessage({ type: 'ready' });
