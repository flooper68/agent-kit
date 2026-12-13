import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex/index.ts';
import type { AgentAdapter } from './types.ts';

export const realAdapters: AgentAdapter[] = [claudeAdapter, codexAdapter];
