import { Component, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Button } from './ui.tsx';

/**
 * Holds back an error while its children are drawn. React would otherwise take
 * the whole window away.
 */
export class Safe extends Component<
  {
    /** In their place. */
    instead: ReactNode;
    /** Another one is worth another try, such as a message that went on. */
    of?: unknown;
    children: ReactNode;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });

  componentDidUpdate(before: { of?: unknown }) {
    if (this.state.failed && before.of !== this.props.of)
      this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? this.props.instead : this.props.children;
  }
}

/** For the whole window, or a whole thread. */
export const Failed = ({
  title,
  about,
  more,
}: {
  title: string;
  about: string;
  /** Beside Reload. */
  more?: ReactNode;
}) => (
  <div
    role="alert"
    className="flex min-h-0 flex-1 items-center justify-center px-4 pb-12"
  >
    <div className="flex w-full max-w-[440px] flex-col items-start gap-4">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted">
        <CircleAlert
          size={22}
          strokeWidth={1.75}
          className="text-destructive-text"
        />
      </span>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{title}</h1>
        <p className="text-sm leading-[22px] text-muted-foreground">{about}</p>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => location.reload()}>Reload</Button>
        {more}
      </div>
    </div>
  </div>
);
