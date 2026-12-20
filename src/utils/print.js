import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

export const PRINT_STYLES = `
  html {
    line-height: 1;
    -ms-text-size-adjust: 100%;
    -webkit-text-size-adjust: 100%
  }
  body {
    font-family: monospace;
    background: #e0e0e0;
    margin: 0;
  }
  @page {
    margin: 0
  }
  .sheet {
    margin: 0 auto;
    overflow: hidden;
    position: relative;
    box-sizing: border-box;
    page-break-after: always;
    background: #fff;
    box-shadow: 0 .5mm 2mm rgba(0, 0, 0, .3);
    margin: 5mm auto;
  }
  body .sheet {
    width: 80mm;
    height: fit-content;
    padding: 0;
  }
  @media print {
    body {
      background: #fff;
    }
    .sheet {
      box-shadow: none;
      margin: 0 auto;
    }
    .page-break {
      page-break-after: always
    }
  }
`;

export function printInIframe(element, { delay = 500 } = {}) {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const frameWindow = iframe.contentWindow;
    const doc = frameWindow?.document;
    if (!frameWindow || !doc) {
      iframe.remove();
      reject(new Error('Browser tidak mendukung print iframe.'));
      return;
    }

    doc.open();
    doc.write(
      '<!doctype html><html><head><meta charset="utf-8"><title>Print Kitchen</title></head><body></body></html>'
    );
    doc.close();

    const style = doc.createElement('style');
    style.innerHTML = PRINT_STYLES;
    doc.head.appendChild(style);

    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const root = createRoot(container);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        root.unmount();
      } catch {
        /* ignore */
      }
      iframe.remove();
    };

    root.render(element);

    setTimeout(() => {
      try {
        frameWindow.focus();
        frameWindow.print();
        frameWindow.addEventListener('afterprint', () => setTimeout(cleanup, 100), { once: true });
        setTimeout(cleanup, 60000);
        resolve();
      } catch (error) {
        cleanup();
        reject(error);
      }
    }, delay);
  });
}

export function usePrintWindow({
  width = 400,
  height = 600,
  title = '',
  onClose,
  autoClose = false,
} = {}) {
  const [ready, setReady] = useState(false);
  const printInProgress = useRef(false);
  const printWindow = useRef(null);
  const container = useRef(null);
  const rootRef = useRef(null);

  const open = children => {
    // Kalo window masih hidup dan ada print di progress → re-print, jangan block
    if (printWindow.current && !printWindow.current.closed) {
      if (container.current) {
        if (!rootRef.current) {
          rootRef.current = createRoot(container.current);
        }
        rootRef.current.render(children);
        setTimeout(() => {
          printWindow.current?.focus();
          printWindow.current?.print();
        }, 500);
      }
      return;
    }
    if (printInProgress.current) return; // cegah double print kalo window blom ready
    printInProgress.current = true;

    // Jika belum dibuka atau sudah ditutup, buka jendela baru
    if (!printWindow.current || printWindow.current.closed) {
      printWindow.current = window.open(
        '',
        title,
        `width=${width},height=${height},left=200,top=200`
      );

      if (!printWindow.current) {
        console.error('Failed to open print window');
        return;
      }

      // Buat kontainer baru
      container.current = printWindow.current.document.createElement('div');
      printWindow.current.document.body.appendChild(container.current);

      // Tambahkan style
      const style = printWindow.current.document.createElement('style');
      style.innerHTML = PRINT_STYLES;
      printWindow.current.document.head.appendChild(style);

      // Pantau jendela tertutup
      const interval = setInterval(() => {
        if (printWindow.current?.closed) {
          clearInterval(interval);
          printInProgress.current = false;
          setReady(false);
          rootRef.current = null;
          onClose?.();
        }
      }, 500);

      setReady(true);
    }

    // Render langsung — ga pake effect biar ga duplicate
    if (container.current && printWindow.current && !printWindow.current.closed) {
      if (!rootRef.current) {
        rootRef.current = createRoot(container.current);
      }
      rootRef.current.render(children);

      setTimeout(() => {
        printWindow.current?.focus();
        printWindow.current?.print();
        if (autoClose) {
          setTimeout(() => {
            printWindow.current?.close();
          }, 300);
        }
      }, 500);
    }
  };

  const close = () => {
    printWindow.current?.close();
    printWindow.current = null;
    container.current = null;
    rootRef.current = null;
    printInProgress.current = false;
    setReady(false);
  };

  return {
    open,
    close,
    isOpen: ready,
    print: () => {
      if (printWindow.current && !printWindow.current.closed) {
        printWindow.current.focus();
        printWindow.current.print();
      }
    },
  };
}
