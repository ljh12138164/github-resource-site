import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          "w-full h-[44px] px-3.5 rounded-xl border border-ink-faint bg-paper-dim text-[15px] text-ink placeholder:text-ink-muted focus:border-signal-hover focus:bg-surface-focus transition-colors disabled:opacity-50",
          className,
        )}
        {...props}
      />
    );
  },
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(
          "w-full p-3.5 rounded-xl border border-ink-faint bg-paper-dim text-[15px] leading-[1.65] text-ink placeholder:text-ink-muted focus:border-signal-hover focus:bg-surface-focus transition-colors disabled:opacity-50",
          className,
        )}
        {...props}
      />
    );
  },
);
