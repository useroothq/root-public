import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13px] font-medium transition-colors duration-fast disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-[#066B39] text-white shadow-[0_1px_2px_rgba(6,107,57,0.22)] hover:bg-[#123C28] dark:bg-[#1E8A52] dark:hover:bg-[#166E40]",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-input bg-card shadow-[0_1px_0_rgba(20,20,18,0.04)] hover:bg-hover",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "text-ink-2 hover:bg-hover hover:text-foreground",
        link: "text-brand-ink underline-offset-4 hover:underline",
      },
      size: {
        // Interface refresh sizes (GET-594): 32 / 28 / 36px, matching the canvas.
        default: "h-8 px-3",
        sm: "h-7 rounded-[7px] px-2.5 text-[12.5px]",
        lg: "h-9 px-4",
        icon: "h-8 w-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

/** A toolbar's secondary action (Filter, Options, a view picker), Attio's bordered button (GET-1644). */
export const toolbarButtonCls =
  "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium text-ink-2 shadow-[0_1px_1px_rgba(16,24,40,0.04)] transition-colors duration-fast hover:bg-hover hover:text-foreground data-[state=open]:bg-hover [&_svg]:size-3.5 [&_svg]:shrink-0";

export { Button, buttonVariants };
