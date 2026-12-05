import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { api } from '../api';
import { Icon } from '../components/Icon';
import { PosterCard } from '../components/PosterCard';
import { EmptyState, ErrorState, Loading } from '../components/Status';
import { pluralize } from '../lib/format';
import { useAsync, useDocumentTitle } from '../lib/useAsync';

const TYPES = [
  { value: '', label: 'All' },
  { value: 'movie', label: 'Films' },
  { value: 'series', label: 'Series' },
] as const;

export default function BrowsePage({ mode = 'browse' }: { mode?: 'browse' | 'search' }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const type = params.get('type') ?? '';
  const genre = params.get('genre') ?? '';
  const sort = params.get('sort') ?? 'name';
  const [draft, setDraft] = useState(q);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const genreId = useId();
  const sortId = useId();

  useDocumentTitle(mode === 'search' ? 'Search' : type === 'movie' ? 'Films' : type === 'series' ? 'Series' : 'Browse');

  // The search page puts the cursor in the box on desktop (not on touch, where it would open the keyboard).
  useEffect(() => {
    if (mode === 'search' && window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus();
  }, [mode]);

  const genres = useAsync(() => api.genres(), []);
  const results = useAsync(() => api.titles({ q, type, genre, sort, limit: 100 }), [q, type, genre, sort]);

  // Keep the box in sync when the URL changes (for example, Back/Forward).
  useEffect(() => setDraft(q), [q]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };

  // Search as the visitor types, after a short pause.
  useEffect(() => {
    if (draft.trim() === q) return;
    const timer = window.setTimeout(() => update({ q: draft.trim() }), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const heading = mode === 'search' ? (q ? `Results for “${q}”` : 'Search') : type === 'movie' ? 'Films' : type === 'series' ? 'Series' : 'All titles';

  return (
    <div className={`page browse browse--${mode}`}>
      <h1 className="page__title">{heading}</h1>
      <form
        className="filters"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          update({ q: draft.trim() });
          inputRef.current?.blur();
        }}
      >
        <div className="field field--search">
          <label htmlFor={searchId} className="visually-hidden">
            Search
          </label>
          <Icon name="search" size={20} className="field__icon" />
          <input
            ref={inputRef}
            id={searchId}
            className="input input--search-large"
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            placeholder="Search films and series"
            value={draft}
            maxLength={100}
            onChange={(event) => setDraft(event.target.value)}
            data-testid="search-input"
          />
        </div>
        {/* Labelled like Genre and Sort by: the label above, the pill control below. */}
        <fieldset className="field field--group">
          <legend className="field__label">Type</legend>
          <div className="segmented">
            {TYPES.map((option) => (
              <button
                key={option.value || 'all'}
                type="button"
                className={`segmented__option${type === option.value ? ' is-selected' : ''}`}
                aria-pressed={type === option.value}
                onClick={() => update({ type: option.value })}
                data-testid={`type-${option.value || 'all'}`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor={genreId} className="field__label">
            Genre
          </label>
          <select
            id={genreId}
            className="input"
            value={genre}
            onChange={(event) => update({ genre: event.target.value })}
            data-testid="genre-select"
          >
            <option value="">All genres</option>
            {(genres.data ?? []).map((g) => (
              <option key={g.name} value={g.name}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={sortId} className="field__label">
            Sort by
          </label>
          <select id={sortId} className="input" value={sort} onChange={(event) => update({ sort: event.target.value })}>
            <option value="name">Title (A–Z)</option>
            <option value="year">Release year</option>
            <option value="newest">Recently added</option>
          </select>
        </div>
      </form>

      <div aria-live="polite" className="browse__summary" data-testid="result-count">
        {results.data && pluralize(results.data.total, 'title')}
      </div>
      {results.loading && !results.data && <Loading />}
      {results.error && <ErrorState message={results.error.message} onRetry={results.reload} />}
      {results.data && results.data.items.length === 0 && (
        <EmptyState title={q ? `No titles match “${q}”.` : 'No titles match these filters.'}>
          <button type="button" className="button button--ghost" onClick={() => setParams(new URLSearchParams())}>
            Clear search and filters
          </button>
        </EmptyState>
      )}
      {results.data && results.data.items.length > 0 && (
        <ul className="poster-grid" data-testid="results">
          {results.data.items.map((title) => (
            <li key={title.id}>
              <PosterCard title={title} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
