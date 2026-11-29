import type { Color } from '../src/model';
import type { Entry, Form, Snapshot, Swatch, ToView } from '../src/protocol';

interface FilterState {
  query: string;
  scope: string;
  category: string;
  tag: string;
  status: string;
}

declare function acquireVsCodeApi(): {
  postMessage(message: object): void;
  getState(): FilterState | undefined;
  setState(state: FilterState): void;
};

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const api = acquireVsCodeApi();
const browse = element('browse');
const search = element<HTMLInputElement>('search');
const scope = element<HTMLSelectElement>('scope');
const scopeLabel = element('scope-label');
const categoryFilter = element<HTMLSelectElement>('category-filter');
const tagFilter = element<HTMLSelectElement>('tag-filter');
const statusFilter = element<HTMLSelectElement>('status-filter');
const summary = element('summary');
const entries = element('entries');
const editor = element<HTMLFormElement>('annotation-form');
const note = element<HTMLTextAreaElement>('note');
const category = element<HTMLSelectElement>('category');
const tags = element<HTMLInputElement>('tags');
const removeButton = element<HTMLButtonElement>('delete');
const saveButton = element<HTMLButtonElement>('save');
const formError = element('form-error');
const swatchContainer = element('swatches');

let snapshot: Snapshot | undefined;
let form: Form | undefined;
let previousFocus: HTMLElement | undefined;
let filters = api.getState() ?? { query: '', scope: '', category: '', tag: '', status: '' };
search.value = filters.query;
statusFilter.value = filters.status;

function options(select: HTMLSelectElement, allLabel: string, items: [string, string][], selected: string): void {
  select.replaceChildren(new Option(allLabel, ''), ...items.map(([key, label]) => new Option(label, key)));
  select.value = items.some(([key]) => key === selected) ? selected : '';
}

function swatch(node: HTMLElement, color: Color): void {
  const shade = snapshot?.colors.find(({ name }) => name === color);
  if (!shade) return;
  node.style.setProperty('--swatch-light', shade.light);
  node.style.setProperty('--swatch-dark', shade.dark);
}

function action(label: string, type: string, entry: Entry): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'text-button';
  button.dataset.action = type;
  button.dataset.id = entry.id;
  button.textContent = label;
  button.setAttribute('aria-label', `${label} annotation in ${entry.file}`);
  button.onclick = () => api.postMessage({ type, id: entry.id });
  return button;
}

function card(entry: Entry): HTMLLIElement {
  const li = document.createElement('li');
  const jump = action(entry.file, 'jump', entry);
  jump.className = 'jump';
  const dot = document.createElement('span');
  dot.className = 'dot';
  swatch(dot, entry.color);
  dot.setAttribute('aria-label', entry.color);
  const path = document.createElement('span');
  path.className = 'path';
  path.textContent = entry.file;
  const location = document.createElement('span');
  location.className = 'line';
  location.textContent = entry.detached ? 'Detached' : `L${entry.line}`;
  jump.setAttribute('aria-label', entry.detached ? `${entry.file}, detached annotation` : `Go to ${entry.file}, line ${entry.line}`);
  jump.replaceChildren(dot, path, location);
  jump.title = entry.detached ?? `${entry.file}, line ${entry.line}`;
  li.append(jump);

  const excerpt = document.createElement('p');
  excerpt.className = entry.note ? 'note-excerpt' : 'code-excerpt';
  excerpt.textContent = entry.note || entry.excerpt;
  li.append(excerpt);

  const detail = document.createElement('div');
  detail.className = 'entry-detail';
  const labels = document.createElement('div');
  labels.className = 'labels';
  const scopeName = !filters.scope && snapshot && snapshot.scopes.length > 1 ? snapshot.scopes.find(({ key }) => key === entry.scope)?.label : '';
  for (const value of [scopeName, entry.category, ...entry.tags.map((tag) => `#${tag}`)]) {
    if (!value) continue;
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = value;
    labels.append(label);
  }
  detail.append(labels, action('Edit', 'edit', entry));
  if (entry.detached) detail.append(action('Reattach', 'reattach', entry));
  li.append(detail);
  return li;
}

function renderBrowse(): void {
  if (!snapshot) return;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset : {};
  options(scope, 'All repositories and folders', snapshot.scopes.map(({ key, label }) => [key, label]), filters.scope);
  scope.hidden = snapshot.scopes.length < 2;
  scopeLabel.hidden = snapshot.scopes.length !== 1;
  scopeLabel.textContent = snapshot.scopes[0]?.label ?? '';
  scopeLabel.title = snapshot.scopes[0]?.description ?? '';
  filters.scope = scope.hidden ? '' : scope.value;
  const inScope = snapshot.entries.filter((entry) => !filters.scope || entry.scope === filters.scope);
  const tagOptions = [...new Set(inScope.flatMap((entry) => entry.tags))].sort((a, b) => a.localeCompare(b));
  options(categoryFilter, 'Any category', snapshot.categories.map((value) => [value, value]), filters.category);
  options(tagFilter, 'Any tag', tagOptions.map((value) => [value, `#${value}`]), filters.tag);
  filters.category = categoryFilter.value;
  filters.tag = tagFilter.value;
  api.setState(filters);

  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const result = inScope.filter((entry) => {
    if (filters.category && entry.category !== filters.category) return false;
    if (filters.tag && !entry.tags.includes(filters.tag)) return false;
    if (filters.status && (entry.detached ? 'detached' : 'attached') !== filters.status) return false;
    const haystack = [entry.file, entry.note, entry.category, entry.excerpt, ...entry.tags, ...entry.tags.map((tag) => `#${tag}`)].join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  entries.replaceChildren(...result.map(card));
  if (focused.id && focused.action) {
    const target = [...entries.querySelectorAll<HTMLButtonElement>('button[data-id]')]
      .find((button) => button.dataset.id === focused.id && button.dataset.action === focused.action);
    target?.focus();
  }

  let message: string;
  if (snapshot.problem) message = snapshot.problem;
  else if (!snapshot.scopes.length) message = 'Open a file or folder to start annotating.';
  else if (!inScope.length) message = 'Select code to add a highlight or note from the Mark My Code context menu.';
  else if (!result.length) message = 'No annotations match your search or filters.';
  else message = `${result.length} annotation${result.length === 1 ? '' : 's'}`;
  summary.textContent = snapshot.hidden ? `${message} · Editor annotations hidden` : message;
}

function renderSwatches(selected: Color): void {
  swatchContainer.replaceChildren();
  for (const shade of snapshot?.colors ?? []) {
    const label = document.createElement('label');
    label.className = 'swatch';
    label.title = shade.name[0].toUpperCase() + shade.name.slice(1);
    swatch(label, shade.name);
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'color';
    radio.value = shade.name;
    radio.checked = shade.name === selected;
    radio.setAttribute('aria-label', label.title);
    const chip = document.createElement('span');
    label.append(radio, chip);
    swatchContainer.append(label);
  }
}

function updateSwatches(shades: Swatch[]): void {
  for (const shade of shades) {
    const radio = swatchContainer.querySelector<HTMLInputElement>(`input[value="${shade.name}"]`);
    if (radio?.parentElement) swatch(radio.parentElement, shade.name);
  }
}

function openForm(next: Form): void {
  if (form?.token === next.token) return;
  const focus = document.activeElement;
  previousFocus = focus instanceof HTMLElement ? focus : undefined;
  form = next;
  element('form-title').textContent = next.title;
  element('form-location').textContent = next.location;
  element('form-excerpt').textContent = next.excerpt;
  note.value = next.note;
  note.required = !next.editing;
  tags.value = next.tags.join(', ');
  options(category, 'No category', (snapshot?.categories ?? []).map((value) => [value, value]), next.category);
  renderSwatches(next.color);
  removeButton.hidden = !next.editing;
  saveButton.disabled = false;
  removeButton.disabled = false;
  formError.hidden = true;
  browse.hidden = true;
  editor.hidden = false;
  note.focus();
}

function closeForm(token: string): void {
  if (form?.token !== token) return;
  form = undefined;
  editor.hidden = true;
  browse.hidden = false;
  (previousFocus?.isConnected ? previousFocus : search).focus();
}

search.addEventListener('input', () => { filters.query = search.value; renderBrowse(); });
for (const [select, name] of [[scope, 'scope'], [categoryFilter, 'category'], [tagFilter, 'tag'], [statusFilter, 'status']] as const) {
  select.addEventListener('change', () => { filters[name] = select.value; renderBrowse(); });
}

editor.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!form || saveButton.disabled) return;
  const color = editor.querySelector<HTMLInputElement>('input[name="color"]:checked')?.value ?? form.color;
  formError.hidden = true;
  saveButton.disabled = true;
  removeButton.disabled = true;
  api.postMessage({ type: 'save', token: form.token, note: note.value, color, category: category.value, tags: tags.value });
});

element('cancel').addEventListener('click', () => {
  if (form) api.postMessage({ type: 'cancel', token: form.token });
});
removeButton.addEventListener('click', () => {
  if (!form) return;
  saveButton.disabled = true;
  removeButton.disabled = true;
  api.postMessage({ type: 'delete', token: form.token });
});
editor.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && form) api.postMessage({ type: 'cancel', token: form.token });
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    editor.requestSubmit();
  }
});

window.addEventListener('message', ({ data }: MessageEvent<ToView>) => {
  switch (data.type) {
    case 'snapshot':
      snapshot = data.snapshot;
      renderBrowse();
      if (form) updateSwatches(snapshot.colors);
      break;
    case 'form': openForm(data.form); break;
    case 'closeForm': closeForm(data.token); break;
    case 'formError':
      if (form?.token !== data.token) break;
      formError.textContent = data.message;
      formError.hidden = !data.message;
      saveButton.disabled = false;
      removeButton.disabled = false;
      break;
  }
});
api.postMessage({ type: 'ready' });
