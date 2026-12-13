import {
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import type { FunctionComponent } from 'react';

const paths = [
  '/app',
  '/threads',
  '/overview',
  '/activity',
  '/settings',
  '/providers',
  '/credentials',
  '/roles',
  '/machines',
  '/connections',
  '/environments',
  '/triggers',
];
export function consoleRouter(
  component: FunctionComponent,
  page: FunctionComponent
) {
  const root = createRootRoute({ component });
  const routeTree = root.addChildren(
    paths.map((path) =>
      createRoute({ getParentRoute: () => root, path, component: page })
    )
  );
  const router = createRouter({ routeTree, defaultPreload: false });
  navigate = (url, replace) => {
    if (replace) router.history.replace(url);
    else router.history.push(url);
  };
  return router;
}
let navigate: (url: string, replace: boolean) => void;
export function go(url: string, replace = false) {
  navigate(url, replace);
}
export function followLink(e: MouseEvent) {
  if (
    e.defaultPrevented ||
    e.button !== 0 ||
    e.ctrlKey ||
    e.shiftKey ||
    e.altKey ||
    e.metaKey ||
    !(e.target instanceof Element)
  )
    return;
  const link = e.target.closest('a[href]');
  if (
    !(link instanceof HTMLAnchorElement) ||
    link.target ||
    link.hasAttribute('download') ||
    link.origin !== location.origin ||
    !paths.includes(link.pathname)
  )
    return;
  e.preventDefault();
  go(link.pathname + link.search + link.hash);
}
