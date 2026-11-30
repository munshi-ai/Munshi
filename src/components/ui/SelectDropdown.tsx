'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { Portal } from './Portal';

export interface SelectDropdownOption {
  value: string;
  label: string;
  secondaryLabel?: string;
  icon?: React.ReactNode;
}

export interface SelectDropdownProps {
  value: string;
  options: SelectDropdownOption[];
  onChange: (value: string) => void;
  title?: string;
  headerTitle?: string;
  placeholder?: string;
  icon?: React.ReactNode;
  className?: string;
  buttonClassName?: string;
  menuClassName?: string;
  menuAlign?: 'left' | 'right';
  menuPlacement?: 'bottom' | 'top';
  disabled?: boolean;
  footer?: (close: () => void) => React.ReactNode;
}

export const SelectDropdown: React.FC<SelectDropdownProps> = ({
  value,
  options,
  onChange,
  title,
  headerTitle,
  placeholder = 'Select option...',
  icon,
  className = '',
  buttonClassName = '',
  menuClassName = '',
  menuAlign = 'left',
  menuPlacement = 'bottom',
  disabled = false,
  footer,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<React.CSSProperties>({});
  const [isFlipped, setIsFlipped] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const activeOption = options.find((opt) => opt.value === value);

  const calculatePosition = useCallback(() => {
    if (!buttonRef.current) return null;
    const rect = buttonRef.current.getBoundingClientRect();
    const bottomInset = window.innerWidth < 768 ? 72 : 0;
    const spaceBelow = Math.max(0, window.innerHeight - bottomInset - rect.bottom);
    const spaceAbove = rect.top;
    const shouldFlip =
      menuPlacement === 'top'
        ? true
        : menuPlacement === 'bottom'
        ? spaceBelow < 150 && spaceAbove > spaceBelow
        : spaceBelow < 200 && spaceAbove > spaceBelow;

    const pos: React.CSSProperties = {
      position: 'fixed',
      zIndex: 70,
      minWidth: Math.max(rect.width, 180),
    };

    if (shouldFlip) {
      pos.bottom = window.innerHeight - rect.top + 4;
      pos.maxHeight = Math.min(280, spaceAbove - 16);
    } else {
      pos.top = rect.bottom + 4;
      pos.maxHeight = Math.min(280, Math.max(140, spaceBelow - 16));
    }

    if (menuAlign === 'right') {
      const rightEdge = window.innerWidth - rect.right;
      pos.right = Math.max(8, rightEdge);
    } else {
      pos.left = Math.max(8, Math.min(rect.left, window.innerWidth - 220));
    }

    return { pos, flipped: shouldFlip };
  }, [menuAlign, menuPlacement]);

  const updatePosition = useCallback(() => {
    const result = calculatePosition();
    if (result) {
      setCoords(result.pos);
      setIsFlipped(result.flipped);
    }
  }, [calculatePosition]);

  const toggleDropdown = () => {
    if (disabled) return;
    if (!isOpen) {
      const result = calculatePosition();
      if (result) {
        setCoords(result.pos);
        setIsFlipped(result.flipped);
      }
      setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;

    updatePosition();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleScrollOrResize = () => {
      updatePosition();
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, updatePosition]);

  const handleSelect = (val: string) => {
    onChange(val);
    setIsOpen(false);
  };

  const defaultButtonStyles =
    'flex w-full items-center justify-between gap-2 rounded-xl border border-munshi-border bg-munshi-surface px-3 py-1.5 text-xs font-medium text-munshi-foreground hover:bg-munshi-surface-subtle focus:border-munshi-accent focus:outline-none focus:ring-1 focus:ring-munshi-accent/30 active:scale-[0.99] transition-all duration-100 ease-out cursor-pointer shadow-2xs';

  return (
    <div className={`relative ${className.includes('w-') ? 'block' : 'inline-block'} ${className}`}>
      {/* Trigger Button */}
      <button
        ref={buttonRef}
        type="button"
        onClick={toggleDropdown}
        disabled={disabled}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        className={`${buttonClassName || defaultButtonStyles} ${
          disabled ? 'opacity-50 cursor-not-allowed' : ''
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 text-left">
          {icon && <span className="shrink-0">{icon}</span>}
          {activeOption?.icon && <span className="shrink-0">{activeOption.icon}</span>}
          <span className="truncate font-medium text-munshi-foreground">
            {activeOption ? activeOption.label : placeholder}
          </span>
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-munshi-muted transition-transform duration-150 ease-out ${
            isOpen ? 'rotate-180 text-munshi-accent' : 'opacity-70'
          }`}
        />
      </button>

      {/* Popover Dropdown Menu Rendered via Portal */}
      {isOpen && (
        <Portal>
          {/* Transparent Backdrop to close */}
          <div
            className="fixed inset-0 z-[69] bg-transparent"
            onClick={() => setIsOpen(false)}
          />

          <div
            ref={menuRef}
            style={coords}
            role="listbox"
            className={`rounded-xl border border-munshi-border bg-munshi-surface py-1 shadow-flyout overflow-y-auto scrollbar-thin ${
              isFlipped ? 'animate-dropdown-top' : 'animate-dropdown-bottom'
            } ${menuClassName || 'w-56'}`}
          >
            {headerTitle && (
              <div className="px-3 py-1.5 text-[length:calc(10px+var(--munshi-font-offset,1px))] font-bold uppercase tracking-wider text-munshi-muted border-b border-munshi-border/60 mb-1">
                {headerTitle}
              </div>
            )}
            <div className="space-y-0.5 px-1">
              {options.map((opt) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(opt.value)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors duration-75 cursor-pointer ${
                      isSelected
                        ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                        : 'text-munshi-foreground hover:bg-munshi-surface-subtle'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                      <span className="truncate">{opt.label}</span>
                      {opt.secondaryLabel && (
                        <span className="text-[length:calc(10px+var(--munshi-font-offset,1px))] text-munshi-muted truncate font-normal">
                          ({opt.secondaryLabel})
                        </span>
                      )}
                    </div>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 text-munshi-accent shrink-0 ml-1.5" />
                    )}
                  </button>
                );
              })}
            </div>
            {footer && (
              <div className="mt-1 pt-1 px-1 border-t border-munshi-border/60">
                {footer(() => setIsOpen(false))}
              </div>
            )}
          </div>
        </Portal>
      )}
    </div>
  );
};
