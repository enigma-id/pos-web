import { createElement, useCallback, useRef, useState } from 'react';

import { getCatalogCacheValue } from './cache';
import { dateFormat } from './common';
import { printInIframe } from './print';
import { KitchenTickets } from '../components/ui/kitchen';

const DAEMON_URL = (
  import.meta.env.VITE_PRINTER_DAEMON_URL || 'http://127.0.0.1:17600'
).replace(/\/+$/, '');

const CONFIGURED_PORT = (() => {
  const port = Number(import.meta.env.VITE_PRINTER_PORT);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
})();

const PAPER_COLUMNS = (() => {
  const columns = Number(import.meta.env.VITE_KITCHEN_PAPER_COLUMNS);
  return Number.isInteger(columns) && columns >= 24 ? columns : 42;
})();

const readString = value => (typeof value === 'string' ? value.trim() : '');

const capitalizeWords = value =>
  String(value ?? '').replace(/\b\w/g, char => char.toUpperCase());

const findCategoryPrinterIp = (categoryId, categoryName) => {
  const categories = getCatalogCacheValue('categories');
  if (!Array.isArray(categories) || categories.length === 0) return '';

  if (categoryId !== undefined && categoryId !== null && categoryId !== '') {
    const match = categories.find(category => String(category?.id) === String(categoryId));
    const ip = readString(match?.printer_ip);
    if (ip) return ip;
  }

  if (categoryName) {
    const normalized = String(categoryName).trim().toLowerCase();
    const match = categories.find(
      category => String(category?.name || '').trim().toLowerCase() === normalized
    );
    return readString(match?.printer_ip);
  }

  return '';
};

const resolveNestedPrinterIp = item =>
  readString(item?.catalog?.category?.printer_ip) ||
  readString(item?.catalog?.category_printer_ip) ||
  readString(item?.catalog?.printer_ip) ||
  readString(item?.category?.printer_ip);

export const resolvePrinterIp = item => {
  const direct = resolveNestedPrinterIp(item) || readString(item?.printer_ip);

  if (direct) return direct;

  const categoryId =
    item?.catalog?.category_id ??
    item?.catalog?.category?.id ??
    item?.category_id ??
    item?.category?.id;

  const categoryName =
    item?.catalog?.category?.name || item?.category_name || item?.category?.name || '';

  return findCategoryPrinterIp(categoryId, categoryName);
};

export const getKitchenItems = data => {
  if (!data) return [];
  if (Array.isArray(data.new_items) && data.new_items.length > 0) return data.new_items;
  return Array.isArray(data.items) ? data.items : [];
};

const findFallbackItem = (item, items) => {
  const catalogId = item?.catalog_id ?? item?.catalog?.id;
  if (catalogId === undefined || catalogId === null) return null;

  return (
    items.find(candidate => String(candidate?.catalog_id ?? candidate?.catalog?.id) === String(catalogId)) ||
    null
  );
};

export const groupKitchenItemsByPrinter = data => {
  const allItems = Array.isArray(data?.items) ? data.items : [];
  const displayItems = getKitchenItems(data);
  const groups = new Map();
  const skipped = [];

  displayItems.forEach(item => {
    const fallback = findFallbackItem(item, allItems);
    let printer =
      resolveNestedPrinterIp(item) ||
      (fallback ? resolveNestedPrinterIp(fallback) : '') ||
      readString(item?.printer_ip) ||
      readString(fallback?.printer_ip);

    if (!printer) {
      const categoryId =
        fallback?.category_id ??
        fallback?.catalog?.category_id ??
        fallback?.catalog?.category?.id ??
        item?.category_id ??
        item?.catalog?.category_id ??
        item?.catalog?.category?.id;
      const categoryName =
        fallback?.catalog?.category?.name ||
        fallback?.category_name ||
        item?.catalog?.category?.name ||
        item?.category_name;
      printer = findCategoryPrinterIp(categoryId, categoryName);
    }

    if (!printer) {
      skipped.push(item);
      return;
    }

    if (!groups.has(printer)) {
      groups.set(printer, { printer, items: [] });
    }
    groups.get(printer).items.push(item);
  });

  return { groups: Array.from(groups.values()), skipped };
};

const splitLines = (value, width) => {
  const words = String(value ?? '')
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return [''];

  const lines = [];
  let current = '';

  words.forEach(word => {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= width) {
      current = candidate;
      return;
    }

    if (current) lines.push(current);

    let rest = word;
    while (rest.length > width) {
      lines.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    current = rest;
  });

  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
};

const encodeText = value =>
  Array.from(
    String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\t/g, ' ')
  ).map(char => {
    const code = char.charCodeAt(0);
    if (code === 0x0a) return 0x0a;
    if (code >= 0x20 && code <= 0x7e) return code;
    return 0x3f;
  });

const buildKitchenEscPos = (detail, items) => {
  const bytes = [];
  const push = command => bytes.push(...command);
  const text = value => push(encodeText(value));
  const line = value => {
    text(value);
    bytes.push(0x0a);
  };
  const row = (left, right) => {
    const rightText = String(right ?? '').trim();
    const leftText = String(left ?? '').trim();
    const available = Math.max(1, PAPER_COLUMNS - rightText.length - 1);
    const lines = splitLines(leftText, available);

    lines.forEach((part, index) => {
      if (index === 0) {
        const padding = Math.max(0, PAPER_COLUMNS - part.length - rightText.length - 1);
        line(`${part}${' '.repeat(padding)} ${rightText}`.trimEnd());
      } else {
        line(part);
      }
    });
  };
  const separator = () => line('-'.repeat(PAPER_COLUMNS));

  push([0x1b, 0x40]); // ESC @ — initialize
  push([0x1b, 0x61, 0x01]); // center
  push([0x1b, 0x45, 0x01]); // bold on
  push([0x1d, 0x21, 0x11]); // double width + height
  line(`** ${detail?.code || '-'} **`);
  push([0x1d, 0x21, 0x00]);
  push([0x1b, 0x45, 0x00]);
  push([0x1b, 0x61, 0x00]); // left
  line('');

  row(dateFormat(detail?.created_at, 'DD-MM-YYYY'), dateFormat(detail?.created_at, 'HH:mm'));
  row('Cashier', detail?.session?.cashier?.name || '-');
  if (detail?.note) row('Bill Name', detail.note);
  if (detail?.membership?.name) row('Member', detail.membership.name);
  if (detail?.bill_name) row('Bill Name', detail.bill_name);

  line('');
  separator();
  push([0x1b, 0x61, 0x01]);
  push([0x1b, 0x45, 0x01]);
  line('# ITEM #');
  push([0x1b, 0x45, 0x00]);
  push([0x1b, 0x61, 0x00]);
  separator();

  items.forEach(item => {
    row(
      capitalizeWords(item?.catalog_name || item?.catalog?.name || '-'),
      String(item?.quantity ?? '')
    );

    (item?.addons || []).forEach(addon => {
      const quantity = addon?.quantity > 0 ? ` (${addon.quantity})` : '';
      const label = `+ ${capitalizeWords(addon?.catalog_name || '-')}${quantity}`;
      splitLines(label, PAPER_COLUMNS).forEach(part => line(part));
    });

    line('');
  });

  for (let i = 0; i < 4; i += 1) bytes.push(0x0a);
  push([0x1d, 0x56, 0x42, 0x00]); // GS V B 0 — partial cut with feed

  return Uint8Array.from(bytes);
};

const bytesToBase64 = bytes => {
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
};

const postPrintJob = async ({ printer, bytes }) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  const body = { printer, data: bytesToBase64(bytes) };
  if (CONFIGURED_PORT) body.port = CONFIGURED_PORT;

  try {
    let response;
    try {
      response = await fetch(`${DAEMON_URL}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error('Local printer daemon timeout. Pastikan daemon berjalan.');
      }
      throw new Error(
        'Tidak dapat terhubung ke local printer daemon. Pastikan daemon sudah diinstall dan berjalan.'
      );
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      throw new Error(payload?.error || `Printer daemon error (${response.status})`);
    }

    if (payload?.success === false) {
      throw new Error(payload?.error || 'Printer daemon reported failure');
    }

    return payload;
  } finally {
    clearTimeout(timeout);
  }
};

export const printKitchen = async detail => {
  const { groups, skipped } = groupKitchenItemsByPrinter(detail);

  if (groups.length === 0) {
    if (skipped.length > 0) {
      throw new Error(
        'Printer IP belum diatur untuk kategori item. Atur printer_ip di kategori terlebih dahulu.'
      );
    }
    throw new Error('Tidak ada item untuk dicetak.');
  }

  const settled = await Promise.allSettled(
    groups.map(async group => {
      const bytes = buildKitchenEscPos(detail, group.items);
      const result = await postPrintJob({ printer: group.printer, bytes });
      return { printer: group.printer, bytes: bytes.length, result };
    })
  );

  const printed = [];
  const failures = [];

  settled.forEach((entry, index) => {
    const group = groups[index];
    if (entry.status === 'fulfilled') {
      printed.push(entry.value);
    } else {
      failures.push({
        printer: group.printer,
        error: entry.reason?.message || 'Unknown error',
      });
    }
  });

  if (failures.length > 0) {
    const error = new Error(
      `Gagal print kitchen: ${failures.map(item => `${item.printer} (${item.error})`).join(', ')}`
    );
    error.printed = printed;
    error.failed = failures;
    error.skipped = skipped.length;
    throw error;
  }

  return { printed, skipped: skipped.length };
};

const buildFallbackGroups = (detail, error) => {
  const { groups, skipped } = groupKitchenItemsByPrinter(detail);
  const failedPrinters = new Set(
    Array.isArray(error?.failed)
      ? error.failed.map(item => item?.printer).filter(Boolean)
      : []
  );

  const result =
    failedPrinters.size > 0
      ? groups.filter(group => failedPrinters.has(group.printer))
      : [...groups];

  if (skipped.length > 0) {
    result.push({ printer: '', items: skipped });
  }

  if (result.length === 0) {
    const items = getKitchenItems(detail);
    if (items.length > 0) result.push({ printer: '', items });
  }

  return result;
};

const showNotification = message => {
  if (typeof document === 'undefined') return;

  const el = document.createElement('div');
  el.setAttribute('role', 'alert');
  el.textContent = message;
  el.className = 'alert alert-warning shadow-lg text-sm';
  el.style.position = 'fixed';
  el.style.top = '1rem';
  el.style.left = '50%';
  el.style.transform = 'translateX(-50%)';
  el.style.zIndex = '10000';
  el.style.maxWidth = '90vw';
  el.style.whiteSpace = 'pre-line';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
};

export function useKitchenPrint() {
  const [isPrinting, setIsPrinting] = useState(false);
  const running = useRef(false);

  const print = useCallback(async detail => {
    if (running.current) return null;
    running.current = true;
    setIsPrinting(true);

    const openFallback = async (groups, message) => {
      if (!Array.isArray(groups) || groups.length === 0) return;
      showNotification(message);
      const content = createElement(KitchenTickets, { data: detail, groups });
      try {
        await printInIframe(content);
      } catch (error) {
        showNotification(error?.message || 'Gagal membuka print browser.');
      }
    };

    try {
      const result = await printKitchen(detail);

      if (result.skipped > 0) {
        const { skipped } = groupKitchenItemsByPrinter(detail);
        if (skipped.length > 0) {
          const skippedNames = skipped
            .map(item => item?.catalog_name || item?.catalog?.name || '-')
            .join(', ');
          await openFallback(
            [{ printer: '', items: skipped }],
            `${skipped.length} item tidak memiliki printer IP${skippedNames ? ` (${skippedNames})` : ''}.\nDialihkan ke print browser.`
          );
        }
      }

      return result;
    } catch (error) {
      if (typeof console !== 'undefined') {
        console.error('[print kitchen] network print failed:', error);
      }
      const groups = buildFallbackGroups(detail, error);
      const failedPrinters = Array.isArray(error?.failed)
        ? error.failed.map(item => item?.printer).filter(Boolean)
        : [];
      const failureReason =
        Array.isArray(error?.failed) && error.failed.length > 0
          ? error.failed.map(item => `${item.printer}: ${item.error}`).join('\n')
          : error?.message || '';
      const message = `Gagal print ke network printer${failedPrinters.length > 0 ? ` ${failedPrinters.join(', ')}` : ''}.\n${failureReason ? `${failureReason}\n` : ''}Dialihkan ke print browser.`;

      if (groups.length > 0) {
        await openFallback(groups, message);
      } else {
        showNotification(error?.message || 'Gagal print kitchen.');
      }

      return null;
    } finally {
      running.current = false;
      setIsPrinting(false);
    }
  }, []);

  return { print, isPrinting };
}
