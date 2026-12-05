import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router';

import { api, type TitleSummary } from '../api';
import { Artwork } from './Artwork';
import { Icon } from './Icon';
import { titleMeta } from './PosterCard';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Results =
  | { status: 'idle' }
  | { status: 'loading'; query: string; items: TitleSummary[]; total: number; slow: boolean }
  | { status: 'done'; query: string; items: TitleSummary[]; total: number }
  | { status: 'error'; query: string };

/** Typing pause before a request, and when a request counts as slow. */
const DEBOUNCE_MS = 140;
const SLOW_MS = 2_500;
/** Grace period before a hover-opened field closes after the pointer leaves it. */
const HOVER_CLOSE_MS = 320;

/**
 * Header search. At rest only the magnifying glass shows, at the upper right of the
 * header. The field opens from it towards the left: its right edge and the icon never
 * move, the icon becomes the right end of the open field, and the left edge travels left.
 *   - Mouse hover opens the field without taking focus; it closes again when the pointer
 *     leaves (icon, field and results count as one area) unless the visitor typed or
 *     clicked into it.
 *   - Click or tap opens it and focuses the input in the same gesture, so the iPhone
 *     keyboard opens at once.
 * Results come from the catalog as the visitor types; an older response never replaces
 * the results of a newer query.
 */
export function HeaderSearch({ open, onOpenChange }: Props) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results>({ status: 'idle' });
  const [active, setActive] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sequence = useRef(0);
  const hoverTimer = useRef(0);
  const fieldId = useId();
  const listId = useId();
  const term = query.trim();

  const cancelHoverClose = () => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = 0;
  };

  const openSearch = () => {
    cancelHoverClose();
    // Render the open state synchronously, then focus inside the same user gesture:
    // iOS only raises the keyboard for a focus() that happens during the tap.
    if (!open) flushSync(() => onOpenChange(true));
    inputRef.current?.focus({ preventScroll: true });
  };

  const close = (returnFocus: boolean) => {
    cancelHoverClose();
    onOpenChange(false);
    setActive(-1);
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
    else if (rootRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };

  // A new page closes search and starts it fresh.
  useEffect(() => {
    onOpenChange(false);
    setQuery('');
    setActive(-1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, search]);

  // Live results with request sequencing: every keystroke aborts the previous request,
  // and a response is applied only if it still belongs to the latest query.
  useEffect(() => {
    if (!open || !term) {
      sequence.current += 1;
      setResults({ status: 'idle' });
      return;
    }
    const id = ++sequence.current;
    const controller = new AbortController();
    setActive(-1);
    setResults((previous) => ({
      status: 'loading',
      query: term,
      items: previous.status === 'done' || previous.status === 'loading' ? previous.items : [],
      total: previous.status === 'done' || previous.status === 'loading' ? previous.total : 0,
      slow: false,
    }));
    const request = window.setTimeout(() => {
      api
        .search(term, controller.signal)
        .then((list) => {
          if (id === sequence.current) setResults({ status: 'done', query: term, items: list.items, total: list.total });
        })
        .catch(() => {
          if (!controller.signal.aborted && id === sequence.current) setResults({ status: 'error', query: term });
        });
    }, DEBOUNCE_MS);
    const slow = window.setTimeout(() => {
      if (id === sequence.current) setResults((r) => (r.status === 'loading' ? { ...r, slow: true } : r));
    }, SLOW_MS);
    return () => {
      window.clearTimeout(request);
      window.clearTimeout(slow);
      controller.abort();
    };
  }, [term, open]);

  // Tapping or clicking outside closes search (without stealing focus).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the results above the iPhone keyboard: size them to the visual viewport.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;
    const root = document.documentElement;
    const sync = () => root.style.setProperty('--visual-height', `${Math.round(viewport.height)}px`);
    sync();
    viewport.addEventListener('resize', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      root.style.removeProperty('--visual-height');
    };
  }, [open]);

  const items = results.status === 'done' || results.status === 'loading' ? results.items : [];
  const total = results.status === 'done' || results.status === 'loading' ? results.total : 0;
  const allPath = `/search?q=${encodeURIComponent(term)}`;
  // Options: each result, then "See all results".
  const optionCount = term ? items.length + 1 : 0;
  const optionId = (index: number) => `${listId}-option-${index}`;
  const showPanel = open && term !== '';

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && optionCount > 0) {
      event.preventDefault();
      setActive((index) => (index + 1) % optionCount);
    } else if (event.key === 'ArrowUp' && optionCount > 0) {
      event.preventDefault();
      setActive((index) => (index <= 0 ? optionCount - 1 : index - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!term) return;
      const chosen = active >= 0 && active < items.length ? items[active] : null;
      navigate(chosen ? `/title/${encodeURIComponent(chosen.id)}` : allPath);
    }
  };

  // Mouse only: touch and pen pointers also send enter/leave events around a tap.
  const onPointerEnter = (event: ReactPointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelHoverClose();
    if (!open) onOpenChange(true); // Opens without focus: hover never steals the caret.
  };
  const onPointerLeave = (event: ReactPointerEvent) => {
    if (event.pointerType !== 'mouse' || !open) return;
    cancelHoverClose();
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = 0;
      const root = rootRef.current;
      // Engaged means focus in the field or results (not on the icon, which keeps focus
      // after Escape), or text typed.
      const active = document.activeElement;
      const inField = !!active && active !== triggerRef.current && !!root?.contains(active);
      const engaged = inField || !!inputRef.current?.value;
      if (!engaged && !root?.matches(':hover')) close(false);
    }, HOVER_CLOSE_MS);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  let status: string;
  if (results.status === 'error') status = 'Search is not available right now. Try again in a moment.';
  else if (results.status === 'loading') status = results.slow ? 'Still searching…' : 'Searching…';
  else if (results.status === 'done' && items.length === 0) status = `No titles match “${results.query}”.`;
  else if (results.status === 'done') status = `${total} ${total === 1 ? 'result' : 'results'}`;
  else status = '';

  return (
    <div
      className={`masthead-search${open ? ' is-open' : ''}`}
      ref={rootRef}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={(event) => {
        // Escape anywhere in search closes it and returns focus to the magnifying glass.
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          close(true);
        }
      }}
    >
      <div className="masthead-search__field" id={fieldId} inert={!open} data-testid="header-search-field">
        <input
          ref={inputRef}
          className="masthead-search__input"
          type="search"
          role="combobox"
          aria-label="Search films and series"
          aria-expanded={showPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showPanel && active >= 0 ? optionId(active) : undefined}
          placeholder="Search films and series"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={100}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          data-testid="header-search-input"
        />
        {query && (
          <button
            type="button"
            className="masthead-search__clear"
            aria-label="Clear search"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus({ preventScroll: true });
            }}
            data-testid="header-search-clear"
          >
            <Icon name="close" size={14} />
          </button>
        )}
        <button type="button" className="masthead-search__close" aria-label="Close search" onClick={() => close(true)} data-testid="header-search-close">
          <span>Close</span>
        </button>
      </div>
      <button
        ref={triggerRef}
        type="button"
        className="masthead-search__trigger"
        aria-label="Search"
        aria-expanded={open}
        aria-controls={fieldId}
        onClick={() => {
          // Open: the icon is the end of the field; it searches for what is typed.
          if (open && term) navigate(allPath);
          else openSearch();
        }}
        tabIndex={open ? -1 : 0}
        data-testid="nav-search"
      >
        <Icon name="search" size={21} />
      </button>
      <div className={`masthead-search__panel${showPanel ? ' is-visible' : ''}`} hidden={!showPanel} data-testid="header-search-panel">
        <p className="masthead-search__status" role="status" aria-live="polite" data-testid="header-search-status">
          {status}
        </p>
        <div
          className={`masthead-search__list${results.status === 'loading' ? ' is-stale' : ''}`}
          id={listId}
          role="listbox"
          aria-label="Search results"
          data-testid="header-search-results"
        >
          {items.map((title, index) => (
            <Link
              key={title.id}
              id={optionId(index)}
              role="option"
              aria-selected={active === index}
              tabIndex={-1}
              to={`/title/${encodeURIComponent(title.id)}`}
              className={`search-result${active === index ? ' is-active' : ''}`}
              onPointerMove={() => setActive(index)}
              data-testid="header-search-result"
              data-title-id={title.id}
              data-available={title.available === false ? 'false' : 'true'}
            >
              <span className="search-result__art">
                <Artwork image={title.poster} alt="" sizes="48px" shape="poster" />
              </span>
              <span className="search-result__text">
                <span className="search-result__name">{title.name}</span>
                <span className="search-result__meta">
                  {titleMeta(title)}
                  {title.available === false && <span className="search-result__soon"> · Coming soon</span>}
                </span>
              </span>
            </Link>
          ))}
          {term && (
            <Link
              id={optionId(items.length)}
              role="option"
              aria-selected={active === items.length}
              tabIndex={-1}
              to={allPath}
              className={`search-result search-result--all${active === items.length ? ' is-active' : ''}`}
              onPointerMove={() => setActive(items.length)}
              data-testid="header-search-all"
            >
              See all results for “{term}”
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
