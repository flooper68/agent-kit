import { registerHooks } from 'node:module';

// The film's modules import each other with `.js` specifiers, as the rest of the package does for its bundler. Node
// runs the renderer's TypeScript directly and finds no such files, so a specifier that fails is tried again as `.ts`.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }

      throw error;
    }
  },
});
