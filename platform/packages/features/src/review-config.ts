// Shared by the owner forms and the private compute service.
export const models = ['claude-opus-5-5', 'claude-sonnet-5'];
export const efforts = ['low', 'medium', 'high'];
export type ReviewConfig = {
  packages?: string[];
  image?: string;
  setup?: string;
  repository: string;
  privateRepo: boolean;
  githubProfile?: string;
  ref: string;
  model: string;
  effort: string;
};
export function validReview(c: ReviewConfig) {
  return (
    c &&
    (c.packages === undefined ||
      (Array.isArray(c.packages) &&
        c.packages.length <= 12 &&
        c.packages.every(
          (name) =>
            typeof name === 'string' &&
            /^[a-z0-9][a-z0-9+.-]{0,62}[a-z0-9]$/.test(name)
        ))) &&
    (c.image === undefined ||
      (typeof c.image === 'string' &&
        /^[a-z][a-z0-9_-]{0,62}$/.test(c.image))) &&
    (c.setup === undefined ||
      (typeof c.setup === 'string' &&
        c.setup.length <= 4000 &&
        !c.setup.includes('\0'))) &&
    typeof c.privateRepo === 'boolean' &&
    (c.githubProfile === undefined ||
      (c.privateRepo &&
        typeof c.githubProfile === 'string' &&
        c.githubProfile !== 'gateway' &&
        /^[a-z][a-z0-9_]{0,30}$/.test(c.githubProfile))) &&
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

export const chatDefaults = {
  model: 'claude-opus-5-5',
  effort: 'medium',
  profile: 'default',
};
