declare module 'foliate-js/view.js' {
  export interface FoliateTocItem {
    label: string;
    href: string;
    subitems?: FoliateTocItem[];
  }

  export interface FoliateRelocateDetail {
    fraction?: number;
    cfi?: string;
    tocItem?: { label?: string; href?: string };
    index?: number;
    range?: Range;
  }

  export interface FoliateRenderer extends HTMLElement {
    setStyles?: (css: string) => void;
    getContents?: () => Array<{ doc: Document; index: number }>;
  }

  export interface FoliateSection {
    linear?: string;
    id?: string;
    load?: () => Promise<string>;
    unload?: () => void;
    createDocument?: () => Promise<Document>;
    resolveHref?: (href: string) => string;
  }

  export interface FoliateBook {
    metadata?: {
      title?: string | Record<string, string>;
      author?: string | Array<string | { name?: string }>;
    };
    toc?: FoliateTocItem[];
    sections?: FoliateSection[];
    resolveHref?: (href: string) => { index: number } | null;
    loadBlob?: (href: string) => Promise<Blob | null>;
    destroy?: () => void;
  }

  export function makeBook(file: File | Blob | string): Promise<FoliateBook>;

  export interface FoliateViewElement extends HTMLElement {
    book?: FoliateBook;
    renderer?: FoliateRenderer;
    lastLocation?: FoliateRelocateDetail | null;
    open(file: File | Blob | string): Promise<void>;
    init(options?: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    goTo(target: string | number): Promise<void>;
    prev(distance?: number): Promise<void>;
    next(distance?: number): Promise<void>;
    close(): void;
  }
}
