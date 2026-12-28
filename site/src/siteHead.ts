import { defineHead } from 'void';

const origin = 'https://gleam.nakazawa.tech';
const image = origin + '/og.png';
const alt = 'Gleam · Think, Explore, Review.';

export function siteHead(title: string, description: string) {
  return defineHead((c) => ({
    link: [
      { href: origin + c.req.path, rel: 'canonical' },
      { href: '/gleam.svg', rel: 'icon' },
    ],
    meta: [
      { content: description, name: 'description' },
      { content: 'website', property: 'og:type' },
      { content: 'Gleam', property: 'og:site_name' },
      { content: title, property: 'og:title' },
      { content: description, property: 'og:description' },
      { content: origin + c.req.path, property: 'og:url' },
      { content: image, property: 'og:image' },
      { content: 'image/png', property: 'og:image:type' },
      { content: '1200', property: 'og:image:width' },
      { content: '630', property: 'og:image:height' },
      { content: alt, property: 'og:image:alt' },
      { content: 'summary_large_image', name: 'twitter:card' },
      { content: image, name: 'twitter:image' },
      { content: alt, name: 'twitter:image:alt' },
    ],
    title,
  }));
}
