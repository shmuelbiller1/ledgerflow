import type { Page } from '@playwright/test';

/** One rendered contrast failure shared by the public-page and overlay colour audits. */
export interface ContrastFailure {
  selector: string;
  text: string;
  fg: string;
  bg: string;
  ratio: number;
  required: number;
  reason: string;
}

/**
 * Measure rendered colours against the real composited background in the browser.
 * - `all`: text, fields, icon-only controls and essential icons (public pages).
 * - `disabled`: inactive controls, which axe skips (overlay matrix).
 */
export async function auditContrast(
  page: Page,
  scope = 'body',
  mode: 'all' | 'disabled' = 'all',
): Promise<ContrastFailure[]> {
  return page.evaluate(({ scopeSelector, auditMode }) => {
    const root = document.querySelector(scopeSelector);
    if (!root) {
      return [{
        selector: scopeSelector, text: '', fg: '', bg: '', ratio: 0, required: 4.5,
        reason: auditMode === 'disabled'
          ? `disabled contrast scope not found: ${scopeSelector}`
          : 'contrast scope not found',
      }];
    }
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('2D canvas unavailable for colour normalisation');
    const cache = new Map<string, [number, number, number, number]>();
    const parse = (css: string): [number, number, number, number] => {
      const key = css || 'rgba(0, 0, 0, 0)';
      const hit = cache.get(key);
      if (hit) return hit;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0, 0, 0, 0)';
      context.fillStyle = key;
      context.fillRect(0, 0, 1, 1);
      const data = context.getImageData(0, 0, 1, 1).data;
      const parsed: [number, number, number, number] = [data[0], data[1], data[2], data[3] / 255];
      cache.set(key, parsed);
      return parsed;
    };
    const blend = (top: number[], bottom: number[]): [number, number, number, number] => {
      const a = top[3];
      return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
    };
    const bgCache = new WeakMap<Element, [number, number, number, number]>();
    const backgroundOf = (element: Element): [number, number, number, number] => {
      const cached = bgCache.get(element);
      if (cached) return cached;
      const layers: Array<[number, number, number, number]> = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color[3] > 0.001) layers.push(color);
      }
      const html = document.documentElement;
      const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
      let result: [number, number, number, number];
      if (bodyBg[3] > 0.999) result = bodyBg;
      else {
        const htmlBg = parse(getComputedStyle(html).backgroundColor);
        result = htmlBg[3] > 0.999
          ? htmlBg
          : (html.classList.contains('dark') ? [10, 25, 32, 1] : [255, 255, 255, 1]);
        if (htmlBg[3] > 0.001 && htmlBg[3] <= 0.999) result = blend(htmlBg, result);
        if (bodyBg[3] > 0.001) result = blend(bodyBg, result);
      }
      for (let index = layers.length - 1; index >= 0; index -= 1) result = blend(layers[index], result);
      bgCache.set(element, result);
      return result;
    };
    const luminance = (color: number[]): number => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
    };
    const ratio = (a: number[], b: number[]): number => {
      const first = luminance(a);
      const second = luminance(b);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const alphaOf = (element: Element): number => {
      let alpha = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        alpha *= Number.parseFloat(getComputedStyle(node).opacity || '1');
      }
      return alpha;
    };
    const visible = (element: Element): boolean => {
      if (element.closest('.sr-only')) return false;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const describe = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const id = element.id ? `#${element.id}` : '';
      const cls = typeof (element as HTMLElement).className === 'string'
        ? `.${(element as HTMLElement).className.trim().split(/\s+/).slice(0, 3).join('.')}`
        : '';
      const text = (element.textContent || '').trim().slice(0, 48).replace(/\s+/g, ' ');
      return `${tag}${id}${cls}${text ? ` "${text}"` : ''}`;
    };
    const backgroundText = (background: number[]) =>
      `rgb(${background.slice(0, 3).map(value => Math.round(value)).join(',')})`;
    const rounded = (value: number) => Math.round(value * 100) / 100;
    const failures: ContrastFailure[] = [];

    if (auditMode === 'disabled') {
      const controls = Array.from(root.querySelectorAll('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]'));
      for (const control of controls) {
        if (!visible(control)) continue;
        const background = backgroundOf(control);
        const style = getComputedStyle(control);
        const alpha = alphaOf(control);
        const text = (control.textContent || '').trim();
        if (text) {
          const foreground = parse(style.color);
          const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
          const value = ratio(composited, background);
          const fontSize = Number.parseFloat(style.fontSize);
          const bold = Number(style.fontWeight) >= 700;
          const required = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
          if (value < required - 0.01) {
            failures.push({
              selector: describe(control), text, fg: style.color, bg: backgroundText(background),
              ratio: rounded(value), required, reason: `text contrast ${value.toFixed(2)} < ${required}`,
            });
          }
        }
        for (const icon of Array.from(control.querySelectorAll('svg'))) {
          if (!visible(icon)) continue;
          const iconStyle = getComputedStyle(icon);
          const foreground = parse(iconStyle.color);
          const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
          const value = ratio(composited, background);
          if (value < 3 - 0.01) {
            failures.push({
              selector: describe(control), text, fg: iconStyle.color, bg: backgroundText(background),
              ratio: rounded(value), required: 3, reason: `icon contrast ${value.toFixed(2)} < 3`,
            });
          }
        }
      }
      return failures;
    }

    const elements = Array.from(root.querySelectorAll('*'));
    if (root instanceof HTMLElement) elements.unshift(root);
    const skipped = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TITLE', 'META', 'LINK']);
    for (const element of elements) {
      if (skipped.has(element.tagName.toUpperCase())) continue;
      if (!visible(element)) continue;
      if (element.closest('[aria-hidden="true"]') && !element.matches('button, a, [role="button"], [role="link"]')) continue;
      const style = getComputedStyle(element);
      const directText = Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && (node.textContent || '').trim().length > 0);
      const isField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName) && !['hidden', 'checkbox', 'radio'].includes((element as HTMLInputElement).type);
      const label = element.getAttribute('aria-label') || element.getAttribute('title') || '';
      const iconOnly = element.matches('button, a, [role="button"], [role="link"]') && Boolean(label) && Boolean(element.querySelector('svg, img')) && !directText;
      if (!directText && !isField && !iconOnly) continue;
      if (element.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]')) continue;
      const alpha = alphaOf(element);
      if (element.matches('button, a, [role="button"], [role="link"], summary, [role="tab"]') && alpha < 0.5) {
        failures.push({
          selector: describe(element), text: (element.textContent || '').trim().slice(0, 60),
          fg: style.color, bg: '', ratio: 0, required: 4.5,
          reason: `interactive control is invisible until hover/focus (effective opacity ${alpha.toFixed(2)})`,
        });
      }
      const background = backgroundOf(element);
      const foreground = parse(style.color);
      const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
      const value = ratio(composited, background);
      const fontSize = Number.parseFloat(style.fontSize);
      const bold = Number(style.fontWeight) >= 700;
      const large = fontSize >= 24 || (fontSize >= 18.66 && bold);
      const required = large ? 3 : 4.5;
      if (value < required - 0.01) {
        failures.push({
          selector: describe(element), text: (element.textContent || '').trim().slice(0, 60),
          fg: style.color, bg: backgroundText(background),
          ratio: rounded(value), required,
          reason: 'rendered text contrast is below WCAG AA',
        });
      }
    }
    for (const icon of Array.from(root.querySelectorAll('button[aria-label] svg, a[aria-label] svg'))) {
      if (!visible(icon)) continue;
      if (icon.closest('[aria-hidden="true"]') && !icon.closest('button, a')) continue;
      const control = icon.closest('button, a');
      if (control && ((control instanceof HTMLButtonElement && control.disabled) || control.getAttribute('aria-disabled') === 'true')) continue;
      const style = getComputedStyle(icon);
      const background = backgroundOf(icon);
      const foreground = parse(style.color);
      const alpha = alphaOf(icon);
      const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
      const value = ratio(composited, background);
      if (value < 3 - 0.01) {
        failures.push({
          selector: describe(icon), text: (icon.closest('button, a')?.getAttribute('aria-label') || '').slice(0, 60),
          fg: style.color, bg: backgroundText(background),
          ratio: rounded(value), required: 3,
          reason: 'essential icon contrast is below 3:1',
        });
      }
    }
    return failures;
  }, { scopeSelector: scope, auditMode: mode });
}

