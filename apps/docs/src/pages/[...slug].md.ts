import { getCollection } from 'astro:content';
import type { APIRoute } from 'astro';
import { source } from '../markdown';

export async function getStaticPaths() {
  return (await getCollection('docs')).map((page) => ({
    params: { slug: page.id },
    props: { text: source(page, page.body ?? '') },
  }));
}
export const GET: APIRoute = ({ props }) => new Response(props.text);
