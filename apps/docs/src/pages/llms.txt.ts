import { getCollection } from 'astro:content';
import { index } from '../markdown';
export async function GET() {
  return new Response(index(await getCollection('docs')));
}
