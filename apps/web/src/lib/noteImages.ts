import type { NoteDomain } from './vaultApi';

export function noteImages(domain: NoteDomain) {
  return {
    allowExternalImages: domain === 'PERSONAL' || domain === 'EXTRAS',
    resolveImage(src: string) {
      if (domain === 'UNASSIGNED' || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(src)) return null;
      const match = /(?:^|\/)Assets\/([a-f0-9]{16}\.(?:png|jpg|gif|webp))$/.exec(src);
      return match ? `/api/vault/assets/${domain}/${match[1]}` : null;
    },
  };
}
