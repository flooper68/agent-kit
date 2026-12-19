import {
  forwardRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cn, Dialog as Base, DropdownMenu } from '@agent-kit/ui';
import {
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  type LucideIcon,
} from 'lucide-react';

// The small parts every screen is made of.

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export const Spin = ({ size = 14 }: { size?: number }) => (
  <LoaderCircle
    size={size}
    strokeWidth={2}
    aria-hidden
    className="animate-spin motion-reduce:animate-none"
  />
);

/** Plain words of the service, where a command stands between backticks. */
export const WithCode = ({ text }: { text: string }) => (
  <>
    {text
      .split('`')
      .map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
  </>
);

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonProps & {
    icon: LucideIcon;
    label: string;
    /** What the tooltip says, when that is not the whole name. */
    tip?: string;
    /** The keys that do the same. */
    keys?: string;
    size?: number;
  }
>(({ icon: Icon, label, tip, keys, size = 16, className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    aria-label={label}
    data-tip={tip ?? label}
    data-tip-keys={keys}
    className={cn('icon-button', className)}
    {...props}
  >
    <Icon size={size} strokeWidth={1.75} />
  </button>
));
IconButton.displayName = 'IconButton';

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonProps & { kind?: 'second' | 'quiet' | 'danger'; small?: boolean }
>(({ kind, small, className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    data-kind={kind}
    data-small={small || undefined}
    className={cn('button', className)}
    {...props}
  />
));
Button.displayName = 'Button';

/** Opens a menu. Shows the choice that is made now. */
export const Pick = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ children, className, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      className={cn('pick', className)}
      {...props}
    >
      {children}
      <ChevronDown size={12} strokeWidth={1.75} />
    </button>
  )
);
Pick.displayName = 'Pick';

export function useCopied(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return { copied, copy };
}

export function CopyButton({
  text,
  label,
  size = 14,
  className,
}: {
  text: string;
  label: string;
  size?: number;
  className?: string;
}) {
  const { copied, copy } = useCopied(text);
  return (
    <IconButton
      icon={copied ? Check : Copy}
      label={copied ? 'Copied' : label}
      size={size}
      className={cn('h-[22px] w-[22px] rounded-md', className)}
      onClick={copy}
    />
  );
}

/** One line of a menu, with a second line that explains it. */
export function MenuItem({
  icon: Icon,
  children,
  about,
  note,
  chosen,
  danger,
  disabled,
  why,
  onSelect,
}: {
  icon?: LucideIcon;
  children: ReactNode;
  about?: ReactNode;
  note?: ReactNode;
  /** Set on lines of which one is chosen. */
  chosen?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Why it cannot be done now. It stays in reach, so that this can be read. */
  why?: string;
  onSelect: () => void;
}) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      aria-disabled={Boolean(disabled || why)}
      data-tip={why}
      aria-description={why}
      // Without a click there is no choice, and the menu stays.
      onClickCapture={(e) => why && e.preventDefault()}
      onSelect={onSelect}
      className={cn(
        'data-[disabled]:opacity-100',
        about ? 'items-start' : 'items-center'
      )}
    >
      {Icon && (
        <Icon
          size={15}
          strokeWidth={1.75}
          className={cn('text-muted-foreground', about && 'mt-px')}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate',
            danger && 'text-destructive-text',
            (disabled || why) && 'text-muted-foreground'
          )}
        >
          {children}
        </span>
        {about && (
          <span className="text-xs text-muted-foreground">{about}</span>
        )}
      </span>
      {note && (
        <span className="max-w-[60%] shrink-0 truncate text-xs text-muted-foreground">
          {note}
        </span>
      )}
      {chosen && <Check size={15} strokeWidth={1.75} aria-label="Chosen" />}
    </DropdownMenu.Item>
  );
}

/** A dialog with its title, one sentence about it, and its buttons. */
export function Dialog({
  title,
  about,
  wide,
  className,
  onClose,
  onSubmit,
  children,
  buttons,
}: {
  title: string;
  about?: ReactNode;
  wide?: boolean;
  className?: string;
  onClose: () => void;
  onSubmit?: () => void;
  children?: ReactNode;
  buttons: ReactNode;
}) {
  return (
    <Base open onOpenChange={(open) => !open && onClose()}>
      <Base.Content size="sm" className={wide ? 'w-[480px]' : className}>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            // A dialog opened from this one is drawn elsewhere, but its
            // events still come through here.
            if (e.target === e.currentTarget) onSubmit?.();
          }}
        >
          <Base.Header>
            <Base.Title>{title}</Base.Title>
            {about && <Base.Description>{about}</Base.Description>}
          </Base.Header>
          {children}
          <Base.Footer>{buttons}</Base.Footer>
        </form>
      </Base.Content>
    </Base>
  );
}

/** One of several things to choose from, with a line that explains it. */
export const Option = ({
  role,
  on,
  about,
  children,
  className,
  ...props
}: Omit<ButtonProps, 'role'> & {
  role: 'checkbox' | 'radio';
  on: boolean;
  about?: ReactNode;
}) => (
  <button
    type="button"
    role={role}
    aria-checked={on}
    className={cn('option', className)}
    {...props}
  >
    <span className="mark">
      {role === 'checkbox' && on && <Check size={12} strokeWidth={3} />}
    </span>
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="font-medium">{children}</span>
      {about && (
        <span className="text-xs text-muted-foreground">
          {typeof about === 'string' ? <WithCode text={about} /> : about}
        </span>
      )}
    </span>
  </button>
);

/** One of a few things beside each other. The arrow keys move between them. */
export const Segments = ({
  label,
  options,
  value,
  className = 'segments',
  onChange,
}: {
  label: string;
  /** `name` says more than `text` shows. */
  options: { key: string; text: ReactNode; name?: string }[];
  value: string;
  className?: string;
  onChange: (key: string) => void;
}) => {
  const keys = options.map(({ key }) => key);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={className}
      onKeyDown={(e) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        const next = by && keys[keys.indexOf(value) + by];
        if (!next) return;
        onChange(next);
        (e.currentTarget.children[keys.indexOf(next)] as HTMLElement).focus();
      }}
    >
      {options.map(({ key, text, name }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={key === value}
          aria-label={name}
          data-tip={name}
          tabIndex={key === value ? 0 : -1}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
};

/** On or off. */
export const Toggle = ({
  on,
  label,
  ...props
}: Omit<ButtonProps, 'children'> & { on: boolean; label?: string }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    className="switch"
    {...props}
  />
);

export function Field({
  label,
  help,
  problem,
  children,
}: {
  label: string;
  help?: string;
  problem?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="font-medium">{label}</span>
      {children}
      {(problem || help) && (
        <span
          role={problem ? 'alert' : undefined}
          className={cn(
            'text-xs',
            problem ? 'text-destructive-text' : 'text-muted-foreground'
          )}
        >
          {problem || help}
        </span>
      )}
    </label>
  );
}
export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input ref={ref} className={cn('field', className)} {...props} />
));
Input.displayName = 'Input';
export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn('field', className)} {...props} />
));
TextArea.displayName = 'TextArea';

/** A quiet line on a page about what happened or what to know. */
export const Strip = ({
  icon: Icon,
  problem,
  children,
  action,
}: {
  icon: LucideIcon;
  problem?: boolean;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <div
    role={problem ? 'alert' : 'status'}
    className="mb-3.5 flex items-start gap-2.5 rounded-[10px] bg-muted/75 px-3 py-[9px]"
  >
    <Icon
      size={16}
      strokeWidth={1.75}
      className={cn(
        'mt-px shrink-0',
        problem ? 'text-destructive-text' : 'text-muted-foreground'
      )}
    />
    <p className="min-w-0 flex-1">{children}</p>
    {action}
  </div>
);

const TONES = {
  warning: 'text-warning-text',
  problem: 'text-destructive-text',
  quiet: 'text-muted-foreground',
};

/** One line above the composer: what is in the way, and the way out. */
export const Banner = ({
  icon: Icon,
  tone,
  children,
  action,
}: {
  icon: LucideIcon;
  tone: keyof typeof TONES;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <div className="banner" role={tone === 'problem' ? 'alert' : 'status'}>
    <Icon size={16} strokeWidth={1.75} className={TONES[tone]} />
    <span className="min-w-0 flex-1 py-1">{children}</span>
    {action}
  </div>
);

/** Anchor position for right-click or keyboard context menus. */
export function contextPoint(e: {
  button?: number;
  clientX: number;
  clientY: number;
  currentTarget: Element;
}): { x: number; y: number } {
  if ((e.button ?? 0) < 0 || (e.clientX === 0 && e.clientY === 0)) {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.round(r.left + 16), y: Math.round(r.top + 16) };
  }
  return { x: e.clientX, y: e.clientY };
}

/** Cursor-anchored context menu for right-click surfaces across the app. */
export function PointMenu({
  at,
  onClose,
  className = 'min-w-[196px]',
  children,
}: {
  at: { x: number; y: number } | null;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  if (!at) return null;
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()}>
      <DropdownMenu.Trigger asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed"
          style={{ left: at.x, top: at.y }}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" sideOffset={0} className={className}>
        {children}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
