import React, { useState, useEffect, useRef } from 'react';
import {
    ClockIcon,
    ChevronUpIcon,
    PlayIcon,
    PauseIcon,
    ArrowPathIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';

interface PomodoroTimerProps {
    className?: string;
}

const POMODORO_STORAGE_KEY = 'tududi_pomodoro_timer';
const DEFAULT_TIME = 25 * 60; // 25 minutes in seconds

interface PomodoroState {
    isActive: boolean;
    timeLeft: number;
    isRunning: boolean;
    startTime?: number;
}

const PomodoroTimer: React.FC<PomodoroTimerProps> = ({ className = '' }) => {
    const { t } = useTranslation();
    const [isActive, setIsActive] = useState(false);
    const [timeLeft, setTimeLeft] = useState(DEFAULT_TIME);
    const [isRunning, setIsRunning] = useState(false);
    const [showCompletionMessage, setShowCompletionMessage] = useState(false);
    const [startTime, setStartTime] = useState<number | null>(null);
    const intervalRef = useRef<NodeJS.Timeout | null>(null);

    // Load state from localStorage on mount
    useEffect(() => {
        const savedState = localStorage.getItem(POMODORO_STORAGE_KEY);
        if (savedState) {
            try {
                const state: PomodoroState = JSON.parse(savedState);
                if (state.isActive) {
                    setIsActive(true);
                    setStartTime(state.startTime || null);

                    // If timer was running, calculate how much time has passed
                    if (state.isRunning && state.startTime) {
                        const elapsed = Math.floor(
                            (Date.now() - state.startTime) / 1000
                        );
                        const newTimeLeft = Math.max(0, DEFAULT_TIME - elapsed);

                        setTimeLeft(newTimeLeft);
                        if (newTimeLeft > 0) {
                            setIsRunning(true);
                        } else {
                            setIsRunning(false);
                            setShowCompletionMessage(true);
                        }
                    } else {
                        // Timer was paused, use the saved timeLeft
                        setTimeLeft(state.timeLeft);
                        setIsRunning(state.isRunning);
                    }
                }
            } catch (error) {
                console.error('Failed to load pomodoro state:', error);
            }
        }
    }, []);

    // Save state to localStorage whenever it changes
    useEffect(() => {
        const state: PomodoroState = {
            isActive,
            timeLeft,
            isRunning,
            startTime: startTime || undefined,
        };
        localStorage.setItem(POMODORO_STORAGE_KEY, JSON.stringify(state));
    }, [isActive, timeLeft, isRunning, startTime]);

    useEffect(() => {
        if (isRunning && timeLeft > 0) {
            intervalRef.current = setInterval(() => {
                setTimeLeft((prev) => {
                    if (prev <= 1) {
                        setIsRunning(false);
                        setShowCompletionMessage(true);
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);
        } else {
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
                intervalRef.current = null;
            }
        }

        return () => {
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
            }
        };
    }, [isRunning, timeLeft]);

    const formatTime = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    };

    const handleTomatoClick = () => {
        setIsActive(true);
        setTimeLeft(DEFAULT_TIME);
        setIsRunning(false);
        setStartTime(null);
    };

    const handlePlayPause = () => {
        if (!isRunning) {
            // Starting the timer - set start time based on current progress
            const elapsedTime = DEFAULT_TIME - timeLeft;
            setStartTime(Date.now() - elapsedTime * 1000);
        }
        setIsRunning(!isRunning);
    };

    const handleReset = () => {
        setIsRunning(false);
        setTimeLeft(DEFAULT_TIME);
        setStartTime(null);
        setShowCompletionMessage(false);
    };

    const handleClose = () => {
        setIsActive(false);
        setIsRunning(false);
        setTimeLeft(DEFAULT_TIME);
        setStartTime(null);
        setShowCompletionMessage(false);
        localStorage.removeItem(POMODORO_STORAGE_KEY);
    };

    const [expanded, setExpanded] = useState(false);
    const anchor = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const open = isActive && expanded;
    useEffect(() => {
        if (showCompletionMessage) setExpanded(true);
    }, [showCompletionMessage]);
    useEffect(() => {
        if (!open) return;
        const outside = (e: PointerEvent) => {
            if (!anchor.current?.contains(e.target as Node)) setExpanded(false);
        };
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setExpanded(false);
                trigger.current?.focus();
            }
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', key);
        };
    }, [open]);
    const toggle = () => {
        if (!isActive) handleTomatoClick();
        setExpanded(!open);
    };
    const close = () => {
        handleClose();
        setExpanded(false);
        trigger.current?.focus();
    };
    const action = isRunning ? t('pomodoro.pause') : t('pomodoro.play');
    return (
        <div ref={anchor} className={'lp-clock ' + className}>
            <button
                type="button"
                ref={trigger}
                title={t('pomodoro.title', 'Pomodoro')}
                aria-label={t('pomodoro.title', 'Pomodoro')}
                aria-expanded={open}
                className="lp-tool"
                onClick={toggle}
            >
                {isActive && !open ? (
                    <span data-running={isRunning}>{formatTime(timeLeft)}</span>
                ) : (
                    <ClockIcon />
                )}
            </button>
            {open && (
                <section
                    className="lp-flyout lp-timer"
                    aria-label={t('pomodoro.title', 'Pomodoro')}
                >
                    <header>
                        <span>{t('pomodoro.title', 'Pomodoro')}</span>
                        <button
                            type="button"
                            onClick={toggle}
                            aria-label={t('pomodoro.minimize', 'Minimize')}
                        >
                            <ChevronUpIcon />
                        </button>
                    </header>
                    <div className="lp-timer-controls">
                        <time role="timer" dateTime={'PT' + timeLeft + 'S'}>
                            {formatTime(timeLeft)}
                        </time>
                        {!showCompletionMessage && (
                            <button
                                className="lp-play"
                                type="button"
                                title={action}
                                aria-label={action}
                                onClick={handlePlayPause}
                            >
                                {isRunning ? <PauseIcon /> : <PlayIcon />}
                            </button>
                        )}
                        <button
                            type="button"
                            title={t('pomodoro.reset')}
                            aria-label={t('pomodoro.reset')}
                            onClick={handleReset}
                        >
                            <ArrowPathIcon />
                        </button>
                        <button
                            type="button"
                            title={t('pomodoro.close')}
                            aria-label={t('pomodoro.close')}
                            onClick={close}
                        >
                            <XMarkIcon />
                        </button>
                    </div>
                    <progress
                        aria-label={t('pomodoro.title', 'Pomodoro')}
                        value={timeLeft}
                        max={DEFAULT_TIME}
                    />
                    {showCompletionMessage && (
                        <div role="status">
                            <strong>{t('pomodoro.complete')}</strong>
                            <p>{t('pomodoro.completeMessage')}</p>
                            <button
                                type="button"
                                className="lp-primary"
                                onClick={close}
                            >
                                {t('pomodoro.done')}
                            </button>
                        </div>
                    )}
                </section>
            )}
        </div>
    );
};

export default PomodoroTimer;
