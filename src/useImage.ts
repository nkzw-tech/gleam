import { useEffect, useState } from 'react';
export type ImageProps = {
  cache?: Map<string, string>;
  cwd: string;
  path: string;
  thumbnail?: boolean;
};

export function useImage({ cache, cwd, path, thumbnail }: ImageProps) {
  const [src, set] = useState(() => cache?.get(path));
  useEffect(() => {
    if (cache?.has(path)) {
      return;
    }
    let live = true;
    void window.gleam.previewImage(path, cwd, thumbnail).then(
      (data) => {
        if (live) {
          cache?.set(path, data);
          set(data);
        }
      },
      () => {
        if (live) {
          set('');
        }
      },
    );
    return () => {
      live = false;
    };
  }, [cache, path, cwd, thumbnail]);
  return [src, set] as const;
}
