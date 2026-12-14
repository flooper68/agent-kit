import { useState } from 'react';
import type { Thread, ThreadChange } from '@agent-kit/protocol';
import {
  Button,
  Dialog,
  DropdownMenu,
  IconButton,
  Input,
  useToast,
} from '@agent-kit/ui';
import { MoreHorizontal } from 'lucide-react';
import type { Client } from './client.ts';

/** What can be done with a thread. With `conversation`, also compact and clear. */
export function ThreadMenu({
  client,
  thread,
  conversation = false,
  className,
}: {
  client: Client;
  thread: Thread;
  conversation?: boolean;
  className?: string;
}) {
  const { addToast } = useToast();
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const [title, setTitle] = useState('');
  const path = `threads/${thread.id}`;
  const call = async (method: string, to: string, body?: object) => {
    setDialog(null);
    try {
      await client.call(method, to, body);
    } catch (error) {
      addToast({ message: (error as Error).message, variant: 'error' });
    }
  };
  const change = (body: ThreadChange) => void call('PATCH', path, body);
  const say = (text: string) => void call('POST', `${path}/messages`, { text });

  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <IconButton
            icon={<MoreHorizontal className="h-4 w-4" />}
            label={`Actions for ${thread.title}`}
            size="sm"
            className={className}
          />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item
            onSelect={() => {
              setTitle(thread.title);
              setDialog('rename');
            }}
          >
            Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => change({ pinned: !thread.pinned })}
          >
            {thread.pinned ? 'Unpin' : 'Pin'}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => change({ archived: !thread.archived })}
          >
            {thread.archived ? 'Unarchive' : 'Archive'}
          </DropdownMenu.Item>
          {conversation && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => say('/compact')}>
                Compact the conversation
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => say('/clear')}>
                Clear the conversation
              </DropdownMenu.Item>
            </>
          )}
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            variant="destructive"
            onSelect={() => setDialog('delete')}
          >
            Delete
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <Dialog.Content size="sm">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (dialog === 'delete') void call('DELETE', path);
              else if (title.trim()) change({ title });
            }}
          >
            <Dialog.Header>
              <Dialog.Title>
                {dialog === 'delete' ? 'Delete this thread?' : 'Rename'}
              </Dialog.Title>
              {dialog === 'delete' && (
                <Dialog.Description>
                  “{thread.title}” and its messages are deleted. Files in its
                  folder stay.
                </Dialog.Description>
              )}
            </Dialog.Header>
            {dialog === 'rename' && (
              <div className="py-4">
                <Input
                  autoFocus
                  aria-label="Title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
            )}
            <Dialog.Footer>
              <Button
                variant="ghost"
                onClick={() => setDialog(null)}
                type="button"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant={dialog === 'delete' ? 'destructive' : 'primary'}
              >
                {dialog === 'delete' ? 'Delete' : 'Save'}
              </Button>
            </Dialog.Footer>
          </form>
        </Dialog.Content>
      </Dialog>
    </>
  );
}
