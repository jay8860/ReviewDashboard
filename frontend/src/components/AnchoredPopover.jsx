import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const MARGIN = 8;
const GAP = 10;

// Horizontal position comes from the clicked element, vertical position from its table row,
// so the popup lines up with the task it belongs to.
const getAnchorRect = (anchor) => {
    const el = anchor?.el;
    if (!el || !el.isConnected) return anchor?.lastRect || null;
    const box = el.getBoundingClientRect();
    const row = anchor?.rowEl && anchor.rowEl.isConnected ? anchor.rowEl.getBoundingClientRect() : box;
    const rect = { left: box.left, right: box.right, top: row.top, bottom: row.bottom };
    anchor.lastRect = rect;
    return rect;
};

const place = (rect, width, height, side) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = side === 'left' ? rect.left - width - GAP : rect.right + GAP;
    if (left < MARGIN || left + width > vw - MARGIN) {
        const other = side === 'left' ? rect.right + GAP : rect.left - width - GAP;
        if (other >= MARGIN && other + width <= vw - MARGIN) left = other;
    }
    left = Math.min(Math.max(left, MARGIN), Math.max(MARGIN, vw - width - MARGIN));
    const top = Math.max(MARGIN, Math.min(rect.top, vh - height - MARGIN));
    return { left, top };
};

/**
 * Floating card rendered through a portal on <body>, so it is positioned against the
 * screen even when a parent uses backdrop-filter/transform (which breaks `position: fixed`).
 * No dimming overlay: a transparent layer only catches outside clicks.
 */
const AnchoredPopover = ({ anchor, onClose, side = 'right', width, className = '', children }) => {
    const panelRef = useRef(null);
    const [pos, setPos] = useState(null);

    const reposition = useCallback(() => {
        const panel = panelRef.current;
        const rect = getAnchorRect(anchor);
        if (!panel || !rect) return;
        const { width: w, height: h } = panel.getBoundingClientRect();
        const next = place(rect, w, h, side);
        setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
    }, [anchor, side]);

    useLayoutEffect(() => { reposition(); });

    useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose?.(); };
        window.addEventListener('resize', reposition);
        window.addEventListener('scroll', reposition, true);
        window.addEventListener('keydown', onKey);
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reposition) : null;
        if (observer && panelRef.current) observer.observe(panelRef.current);
        return () => {
            window.removeEventListener('resize', reposition);
            window.removeEventListener('scroll', reposition, true);
            window.removeEventListener('keydown', onKey);
            observer?.disconnect();
        };
    }, [reposition, onClose]);

    return createPortal(
        <>
            <div className="fixed inset-0 z-[1000]" onMouseDown={onClose} />
            <div
                ref={panelRef}
                className={`fixed left-0 top-0 z-[1001] flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-slate-800 ${className}`}
                style={{
                    width,
                    maxWidth: `calc(100vw - ${MARGIN * 2}px)`,
                    maxHeight: `calc(100vh - ${MARGIN * 2}px)`,
                    transform: `translate(${pos ? pos.left : 0}px, ${pos ? pos.top : 0}px)`,
                    visibility: pos ? 'visible' : 'hidden',
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                {children}
            </div>
        </>,
        document.body
    );
};

export default AnchoredPopover;
