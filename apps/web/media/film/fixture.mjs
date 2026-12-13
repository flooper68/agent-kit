// Standalone local Worker for filming. Never bound by a deployment config.
export default {
  async fetch(request, env) {
    const saved = new URL(request.url).pathname.split('/')[2];
    const action = new URL(request.url).pathname.split('/')[1];
    if (action === 'stop' || action === 'cleanup')
      return new Response(null, { status: 204 });
    if (action === 'credentials')
      return Response.json({
        bindings: [
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_DEMO' },
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_WORK' },
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_NEXT' },
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_FRESH' },
          { provider: 'claude', slot: 'AK_OWNER_ANTHROPIC_TEST' },
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_REVIEW' },
          { provider: 'claude', slot: 'AK_OWNER_CLAUDE_CLIENT' },
          { provider: 'github', slot: 'AK_OWNER_GITHUB_READ' },
        ],
      });
    if (action === 'ready')
      return Response.json({
        configured: true,
        chat: true,
        scoped: true,
        continuity: 1,
      });
    if (action === 'images')
      return Response.json({
        images: ['runner'],
      });
    if (action === 'chat') {
      const { question } = await request.json();
      let body =
        'Simulated Chat. Ask me to set up a Cloudflare environment for flooper68/agent-kit.';
      if (
        /set up/i.test(question) &&
        question.includes('flooper68/agent-kit')
      ) {
        const message = new URL(request.url).pathname.split('/')[2];
        const call = async (data) => {
          const response = await env.CHAT_TOOLS.fetch(
            'https://internal/' + message,
            { method: 'POST', body: JSON.stringify(data) }
          );
          if (!response.ok) throw Error('Chat bridge unavailable');
          return response.json();
        };
        const { tools } = await call({ method: 'tools/list' });
        if (!tools.some((t) => t.name === 'create_environment'))
          throw Error('No setup tool');
        const result = await call({
          method: 'tools/call',
          name: 'create_environment',
          arguments: {
            name: 'Agent Kit workspace',
            repository: 'flooper68/agent-kit',
            setup: 'test -f package.json && ffmpeg -version',
          },
        });
        body = result.isError
          ? result.content[0].text
          : 'Simulated Chat · The workspace is ready. Start a thread from the verified revision.';
      }
      return Response.json({
        body,
        checkpoint: saved,
        input: 300,
        output: 60,
        cached: 0,
        model: 'claude-opus-5-5',
      });
    }
    if (action === 'review') {
      const { checkpoint, question } = await request.json();
      const head = question?.match(/to ([0-9a-f]{40})\./)?.[1];
      return Response.json({
        checkpoint: saved,
        body: head
          ? JSON.stringify({
              head,
              verdict: head.startsWith('1') ? 'changes_requested' : 'approved',
              findings: head.startsWith('1')
                ? 'Cover empty input.'
                : 'Checks pass.',
            })
          : checkpoint
            ? '**Simulated follow-up**\n\nThe thread keeps its original commit. Start a new thread to review a newer revision.'
            : '**Simulated review · Thread cancellation**\n\nA late answer must never appear after **Stop**. In `controller.ts`, completion checks the stop request before saving a reply.\n\n**Regression test**\n\nRequest a stop, then deliver a late completion. Verify that no reply is published and the mission stays on its current step.',
        input: 1850,
        output: 135,
        cached: 540,
        model: 'claude-opus-5-5',
      });
    }
    if (!['test', 'prepare'].includes(action))
      return new Response(null, { status: 404 });
    const config = await request.json();
    if (config.privateRepo) return Response.json({ failure: 'github' });
    if (config.image && config.image !== 'runner')
      return Response.json({ failure: 'image' });
    if (
      config.setup &&
      config.setup !== 'test -f package.json && ffmpeg -version'
    )
      return Response.json({ failure: 'setup' });
    return Response.json({
      workspace: {
        image: 'runner',
        bun: '1.3.14',
        ffmpeg: '5.1.9',
        setup: config.setup ? 'passed' : undefined,
        reviewBase: config.reviewBase,
        sha: config.reviewBase
          ? config.ref
          : '0403841ec0348a4790d75326ff9ca0b6deef1b05',
        node: 'v24.24.0',
        pnpm: '10.32.1',
        git: 'git version 2.39.5',
        claude: '2.1.293 (simulation)',
      },
      configured: true,
    });
  },
};
