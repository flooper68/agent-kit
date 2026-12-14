import type { Meta, StoryObj } from '@storybook/react';
import { QuestionCard } from './QuestionCard';

const meta: Meta<typeof QuestionCard> = {
  title: 'Chat/Chat Components/QuestionCard',
  component: QuestionCard,
  args: {
    onAnswer: () => {},
    questions: [
      {
        question: 'Which database should I use?',
        options: [
          { label: 'SQLite', description: 'One file, nothing to run' },
          { label: 'Postgres', description: 'A server of its own' },
        ],
      },
    ],
  },
};
export default meta;

type Story = StoryObj<typeof QuestionCard>;

export const OneChoice: Story = {};

export const SeveralChoices: Story = {
  args: {
    questions: [
      {
        question: 'Which platforms?',
        multiSelect: true,
        options: [{ label: 'Mac' }, { label: 'Linux' }, { label: 'Windows' }],
      },
    ],
  },
};
