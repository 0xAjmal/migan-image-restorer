import { useId, type ReactNode } from "react";

export interface LabeledFieldProps {
  label: string;
  hideLabel?: boolean;
  id?: string;
  className?: string;
  labelClassName?: string;
  children: (id: string) => ReactNode;
}

export function LabeledField({
  label,
  hideLabel = false,
  id,
  className,
  labelClassName,
  children
}: LabeledFieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;

  if (hideLabel) {
    return (
      <>
        <label htmlFor={fieldId} className="sr-only">
          {label}
        </label>
        {children(fieldId)}
      </>
    );
  }

  return (
    <div className={className ? `field ${className}` : "field"}>
      <label htmlFor={fieldId} className={labelClassName}>
        {label}
      </label>
      {children(fieldId)}
    </div>
  );
}
