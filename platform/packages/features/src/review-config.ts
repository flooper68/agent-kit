// Shared by the owner forms and the private compute service.
export const models = ['claude-opus-5-5', 'claude-sonnet-5'];
export const efforts = ['low', 'medium', 'high'];
export type ReviewConfig = {
  repository: string;
  privateRepo: boolean;
  ref: string;
  model: string;
  effort: string;
};
export function validReview(c: ReviewConfig) {
  return (
    c &&
    typeof c.privateRepo === 'boolean' &&
    typeof c.repository === 'string' &&
    typeof c.ref === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9._-]{0,99}$/.test(
      c.repository
    ) &&
    !c.repository.endsWith('.git') &&
    !c.repository.includes('..') &&
    c.ref.length <= 160 &&
    c.ref
      .split('/')
      .every(
        (part) =>
          /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part) &&
          !part.includes('..') &&
          !part.endsWith('.') &&
          !part.endsWith('.lock')
      ) &&
    models.includes(c.model) &&
    efforts.includes(c.effort)
  );
}
