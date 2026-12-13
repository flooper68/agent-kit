import {
  Children,
  isValidElement,
  useId,
  useState,
  type ReactNode,
} from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  Select,
  SelectPopover as Popover,
  type SelectOption,
} from '@agent-kit/ui/console';

function optionsFor(children: ReactNode): SelectOption[] {
  return Children.toArray(children).flatMap((item) => {
    if (
      !isValidElement<{
        value?: string;
        children: ReactNode;
        disabled?: boolean;
      }>(item)
    )
      return [];
    const { value, children, disabled } = item.props;
    if (item.type === 'optgroup') return optionsFor(children);
    const label = Children.toArray(children).join('');
    return [{ value: value ?? label, label, disabled }];
  });
}
type Props = {
  children?: ReactNode;
  options?: SelectOption[];
  name?: string;
  'aria-label'?: string;
  value?: string;
  defaultValue?: string;
  disabled?: boolean;
  display?: ReactNode;
  onChange?: (e: { target: { value: string } }) => void;
};
export function Choice({
  children,
  options = optionsFor(children),
  name,
  value,
  defaultValue,
  disabled,
  display,
  onChange,
  ...props
}: Props) {
  const [picked, setPicked] = useState(defaultValue);
  const current = value ?? picked ?? options[0]?.value ?? '';
  const change = (next: string) => {
    setPicked(next);
    onChange?.({ target: { value: next } });
  };
  const label = props['aria-label'];
  // Radix reserves an empty item value for its placeholder. Keep actual form values unchanged.
  return (
    <>
      {options.length > 7 ? (
        <SearchChoices
          label={label}
          options={options}
          disabled={disabled}
          current={current}
          display={display}
          change={change}
        />
      ) : (
        <Select
          compact
          ariaLabel={props['aria-label']}
          className={display ? 'ak-choice inline-choice' : 'ak-choice'}
          value={'v:' + current}
          options={options.map((o) => ({ ...o, value: 'v:' + o.value }))}
          disabled={disabled || !options.length}
          display={display}
          onValueChange={(v) => change(v.slice(2))}
        />
      )}
      {name && (
        <input type="hidden" name={name} disabled={disabled} value={current} />
      )}
    </>
  );
}

function SearchChoices({
  label,
  options,
  current,
  display,
  disabled,
  change,
}: {
  label?: string;
  options: SelectOption[];
  current: string;
  display?: ReactNode;
  disabled?: boolean;
  change: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, filter] = useState('');
  const [cursor, move] = useState(0);
  const id = useId();
  const matches = options.filter((o) =>
    o.label.toLowerCase().includes(query.trim().toLowerCase())
  );
  const enabled = matches.filter((o) => !o.disabled);
  function choose(item?: SelectOption) {
    if (!item || item.disabled) return;
    change(item.value);
    setOpen(false);
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        filter('');
        move(0);
        setOpen(v);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className={'ak-choice ' + (display ? 'inline-choice' : '')}
          disabled={disabled}
          aria-label={label}
          aria-controls={id}
          role="combobox"
          aria-expanded={open}
          data-choice={'v:' + current}
        >
          <span>
            {display || options.find((o) => o.value === current)?.label}
          </span>
          <ChevronDown size={14} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={4}
          collisionPadding={10}
          className="choice-menu"
          aria-label={label}
        >
          <input
            type="search"
            autoComplete="off"
            placeholder="Search…"
            aria-label={'Search ' + (label || 'options')}
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={
              enabled[cursor] ? id + '-' + cursor : undefined
            }
            value={query}
            onChange={(e) => {
              filter(e.target.value);
              move(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                choose(enabled[cursor]);
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = Math.max(
                  0,
                  Math.min(
                    enabled.length - 1,
                    cursor + (e.key === 'ArrowDown' ? 1 : -1)
                  )
                );
                move(next);
                document
                  .getElementById(id + '-' + next)
                  ?.scrollIntoView({ block: 'nearest' });
              }
            }}
          />
          <div role="listbox" id={id} aria-label={label}>
            {matches.map((o) => (
              <button
                type="button"
                key={o.value}
                role="option"
                aria-selected={o.value === current}
                data-highlighted={o === enabled[cursor]}
                id={o.disabled ? undefined : id + '-' + enabled.indexOf(o)}
                disabled={o.disabled}
                onClick={() => choose(o)}
              >
                {o.label}
                {o.value === current && <Check size={14} />}
              </button>
            ))}
            {!matches.length && <p>No results</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
