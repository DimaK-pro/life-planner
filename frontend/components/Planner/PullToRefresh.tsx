import React, {
    createContext,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import { plannerText } from '../../utils/plannerTranslation';
import './pull-to-refresh.css';

type Reload = (() => Promise<unknown>) | null;
const Refresh = createContext<React.MutableRefObject<Reload> | null>(null);

// Only opt in views with a safe read path. Keep editors and navigation mounted.
export function usePullRefresh(read: Reload) {
    const target = useContext(Refresh);
    useLayoutEffect(() => {
        if (!target) return;
        target.current = read;
        return () => {
            target.current = null;
        };
    }, [target, read]);
}

const threshold = 82;
const editor =
    'input,textarea,select,[contenteditable="true"],[role="textbox"]';
function canPull(target: EventTarget | null, root: HTMLElement) {
    if (
        !(target instanceof Element) ||
        target.closest(
            editor +
                ',[draggable="true"],[role="slider"],dialog,[role="dialog"]'
        ) ||
        document.activeElement?.matches(editor) ||
        document.querySelector(
            'dialog[open],[aria-modal="true"],[aria-grabbed="true"]'
        )
    )
        return false;
    // The calendar grid scrolls independently of the page.
    for (let node: Element | null = target; node; node = node.parentElement) {
        if (node.scrollTop > 0) return false;
        if (node === root) return true;
    }
    return false;
}

export default function PullToRefresh({
    route,
    children,
}: {
    route: string;
    children: React.ReactNode;
}) {
    const read = useRef<Reload>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const [label, setLabel] = useState('');
    useEffect(() => {
        const root = viewport.current!;
        let origin: Touch | undefined;
        let armed = false;
        let busy = false;
        let disposed = false;
        let timer: number | undefined;
        setLabel('');

        function reset() {
            if (!origin) return;
            origin = undefined;
            armed = false;
            root.style.removeProperty('--lp-pull');
            root.removeAttribute('data-pulling');
            setLabel('');
        }
        function start(event: TouchEvent) {
            reset();
            if (
                busy ||
                !read.current ||
                event.touches.length !== 1 ||
                !canPull(event.target, root)
            )
                return;
            origin = event.touches[0];
        }
        function move(event: TouchEvent) {
            if (!origin) return;
            const touch = event.touches[0];
            if (
                event.touches.length !== 1 ||
                touch.identifier !== origin.identifier ||
                event.defaultPrevented ||
                !event.cancelable ||
                !read.current
            )
                return reset();
            const dy = touch.clientY - origin.clientY;
            const dx = Math.abs(touch.clientX - origin.clientX);
            if (dy <= 0 || dx >= dy) return reset();
            event.preventDefault();
            if (dy < 6 && !armed) return;
            window.clearTimeout(timer);
            armed = dy >= threshold;
            root.setAttribute('data-pulling', '');
            root.style.setProperty('--lp-pull', Math.min(60, dy * 0.58) + 'px');
            setLabel(
                armed
                    ? plannerText('Release to refresh')
                    : plannerText('Pull to refresh')
            );
        }
        async function end(event: TouchEvent) {
            const run =
                armed &&
                !event.touches.length &&
                !event.defaultPrevented &&
                canPull(event.target, root) &&
                read.current;
            reset();
            if (!run || busy) return;
            busy = true;
            setLabel(plannerText('Refreshing…'));
            try {
                await run();
                if (!disposed) setLabel(plannerText('Refreshed'));
            } catch {
                if (!disposed) setLabel(plannerText('Refresh failed'));
            } finally {
                busy = false;
                if (!disposed)
                    timer = window.setTimeout(() => setLabel(''), 1500);
            }
        }
        root.addEventListener('touchstart', start, { passive: true });
        root.addEventListener('touchmove', move, { passive: false });
        root.addEventListener('touchcancel', reset);
        root.addEventListener('touchend', end);
        return () => {
            disposed = true;
            reset();
            window.clearTimeout(timer);
            root.removeEventListener('touchstart', start);
            root.removeEventListener('touchmove', move);
            root.removeEventListener('touchcancel', reset);
            root.removeEventListener('touchend', end);
        };
    }, [route]);

    return (
        <Refresh.Provider value={read}>
            <div className="lp-viewport" ref={viewport}>
                {children}
            </div>
            <div className="lp-refresh-status" role="status">
                {label}
            </div>
        </Refresh.Provider>
    );
}
