import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Attachment } from '@agent-kit/protocol';
import { createCodexMapper } from './adapters/codex/map.ts';
import { createClaudeMapper } from './adapters/claude-map.ts';
import { createFiles } from './files.ts';
import {
  boot,
  call,
  home,
  items,
  raw,
  say,
  service,
  start,
  until,
} from './harness.ts';

// Minimal valid 1x1 PNG buffers with distinct pixel payloads.
const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6z8AAAAASUVORK5CYII=',
  'base64'
);
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64'
);

const attachmentsDir = () => join(home, 'attachments');

it('snapshots viewed images on Read, preserves distinct before/after overwrites and unlinks, and cleans up on thread delete', async () => {
  await boot();
  const thread = await start('fake');
  const file = join(thread.folder, 'check.png');
  writeFileSync(file, PNG_A);

  // First read snapshots PNG_A.
  await say(thread.id, `tool Read ${JSON.stringify({ file_path: file })}`);
  await until(thread.id, 'idle');
  await vi.waitFor(async () => {
    const list = await items(thread.id);
    const tool = list.find(
      (i) => i.content.kind === 'tool' && i.content.name === 'Read'
    );
    expect(
      tool?.content.kind === 'tool' && (tool.content.images?.length ?? 0) > 0
    ).toBe(true);
  });

  // Overwrite the same path with PNG_B, read it again, then delete the original file.
  writeFileSync(file, PNG_B);
  await say(thread.id, `tool Read ${JSON.stringify({ file_path: file })}`);
  await until(thread.id, 'idle');
  await vi.waitFor(async () => {
    const list = await items(thread.id);
    const reads = list.filter(
      (i) =>
        i.content.kind === 'tool' &&
        i.content.name === 'Read' &&
        (i.content.images?.length ?? 0) > 0
    );
    expect(reads).toHaveLength(2);
  });
  rmSync(file);

  const reads = (await items(thread.id)).filter(
    (i) => i.content.kind === 'tool' && i.content.name === 'Read'
  );
  expect(reads).toHaveLength(2);
  const firstSnap =
    reads[0]!.content.kind === 'tool' ? reads[0]!.content.images?.[0] : null;
  const secondSnap =
    reads[1]!.content.kind === 'tool' ? reads[1]!.content.images?.[0] : null;
  expect(firstSnap).toBeTruthy();
  expect(secondSnap).toBeTruthy();
  expect(firstSnap!.id).not.toBe(secondSnap!.id);
  expect(firstSnap!.mimeType).toBe('image/png');

  // Both snapshots remain downloadable with their original distinct bytes even after deletion.
  const gotA = Buffer.from(
    await (await raw(`files/${firstSnap!.id}`)).arrayBuffer()
  );
  const gotB = Buffer.from(
    await (await raw(`files/${secondSnap!.id}`)).arrayBuffer()
  );
  expect(gotA.equals(PNG_A)).toBe(true);
  expect(gotB.equals(PNG_B)).toBe(true);

  // Orphan cleanup preserves active viewed-image snapshots.
  const files = createFiles(
    service.db,
    home,
    () => 'test',
    () => {}
  );
  await files.clean(0);
  expect(existsSync(join(attachmentsDir(), firstSnap!.id))).toBe(true);
  expect(existsSync(join(attachmentsDir(), secondSnap!.id))).toBe(true);

  // Deleting the thread deletes its viewed-image snapshots from disk and DB.
  await call('DELETE', `threads/${thread.id}`);
  expect(existsSync(join(attachmentsDir(), firstSnap!.id))).toBe(false);
  expect(existsSync(join(attachmentsDir(), secondSnap!.id))).toBe(false);
  expect(files.find(firstSnap!.id)).toBeNull();
  expect(files.find(secondSnap!.id)).toBeNull();
});

it('detects extensionless PNGs by magic bytes, skips non-images/empty files, and reuses existing attachments', async () => {
  await boot();
  const thread = await start('fake');
  const files = createFiles(
    service.db,
    home,
    () => 'test',
    () => {}
  );

  const noExt = join(thread.folder, 'temp-frame');
  writeFileSync(noExt, PNG_A);
  const snap = await files.snapshot(noExt, thread.folder);
  expect(snap).toMatchObject({ name: 'temp-frame', mimeType: 'image/png' });

  const plain = join(thread.folder, 'notes.txt');
  writeFileSync(plain, 'hello world');
  expect(await files.snapshot(plain, thread.folder)).toBeNull();

  const empty = join(thread.folder, 'empty.png');
  writeFileSync(empty, '');
  expect(await files.snapshot(empty, thread.folder)).toBeNull();

  // Reading an existing user image attachment reuses the exact Attachment without copying bytes.
  const uploaded = (await (
    await raw('files', {
      method: 'POST',
      body: PNG_B,
      headers: {
        'content-type': 'image/png',
        'x-file-name': encodeURIComponent('shot.png'),
      },
    })
  ).json()) as Attachment;
  const attachedPath = files.pathOf(uploaded);
  const reused = await files.snapshot(attachedPath, thread.folder);
  expect(reused).toEqual(uploaded);

  // Reading an existing non-image attachment (e.g. PDF) does NOT reuse it as a viewed image.
  const pdf = (await (
    await raw('files', {
      method: 'POST',
      body: '%PDF-1.4\n%fake',
      headers: {
        'content-type': 'application/pdf',
        'x-file-name': encodeURIComponent('spec.pdf'),
      },
    })
  ).json()) as Attachment;
  expect(await files.snapshot(files.pathOf(pdf), thread.folder)).toBeNull();

  // Files larger than 25 MB are skipped cleanly.
  const huge = join(thread.folder, 'huge.png');
  writeFileSync(huge, Buffer.concat([PNG_A, Buffer.alloc(25_000_001)]));
  expect(await files.snapshot(huge, thread.folder)).toBeNull();
  rmSync(huge);
});

it('flags viewedImage in Codex imageView and Claude image tool_result mappers', () => {
  const codex = createCodexMapper();
  const codexEnded = codex('item/completed', {
    item: { type: 'imageView', id: 'iv-1', path: '/tmp/frame' },
  });
  expect(codexEnded.find((e) => e.type === 'tool_ended')).toMatchObject({
    type: 'tool_ended',
    callId: 'iv-1',
    viewedImage: true,
  });

  const claude = createClaudeMapper();
  const claudeEnded = claude.map({
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'tu-1',
          content: [{ type: 'image', source: { type: 'base64', data: '' } }],
        },
      ],
    },
  } as never);
  expect(claudeEnded.find((e) => e.type === 'tool_ended')).toMatchObject({
    type: 'tool_ended',
    callId: 'tu-1',
    viewedImage: true,
  });
});
