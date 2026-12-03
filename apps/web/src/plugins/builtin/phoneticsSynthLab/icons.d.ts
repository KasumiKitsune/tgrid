export declare const RIBBON_ICONS: Readonly<{
  speak: string;
  toCanvas: string;
  lab: string;
  quiz: string;
  grade: string;
  [key: string]: string;
}>;

export declare const UI_ICONS: Readonly<Record<string, string>>;

export declare function renderIcon(name: string, size?: number, extraClass?: string): string;
