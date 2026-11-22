import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          "w-full h-[44px] px-3.5 rounded-[10px] border border-ink-faint bg-well text-[14.5px] text-ink placeholder:text-ink-muted focus:border-signal focus:bg-paper-dim transition-colors disabled:opacity-50",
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
          "w-full p-3.5 rounded-[10px] border border-ink-faint bg-well text-[14.5px] leading-[1.65] text-ink placeholder:text-ink-muted focus:border-signal focus:bg-paper-dim transition-colors disabled:opacity-50",
          className,
        )}
        {...props}
      />
    );
  },
);
