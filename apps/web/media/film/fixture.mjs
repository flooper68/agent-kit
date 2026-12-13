// Standalone local Worker for filming. Never bound by a deployment config.
export default {
  async fetch(request) {
    const action = new URL(request.url).pathname.split('/')[1];
    if (action === 'stop') return new Response(null, { status: 204 });
    if (action === 'ready') return Response.json({ configured: true });
    if (action === 'review') {
      const { previous } = await request.json();
      return Response.json({
        body: previous.length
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
    return Response.json({
      workspace: {
        sha: '0403841ec0348a4790d75326ff9ca0b6deef1b05',
        node: 'v24.24.0',
        pnpm: '10.32.1',
        git: 'git version 2.39.5',
        claude: '2.1.293 (simulation)',
      },
      configured: true,
    });
  },
};
