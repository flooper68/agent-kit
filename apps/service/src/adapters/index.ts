import { claudeAdapter } from './claude.ts';
import type { AgentAdapter } from './types.ts';

export const realAdapters: AgentAdapter[] = [claudeAdapter];
