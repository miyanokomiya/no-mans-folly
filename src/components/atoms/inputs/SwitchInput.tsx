import { useCallback } from "react";

interface Props {
  value: boolean;
  onChange?: (val: boolean) => void;
  label: string;
}

export const SwitchInput: React.FC<Props> = ({ value, onChange, label }) => {
  const handleClick = useCallback(() => {
    onChange?.(!value);
  }, [value, onChange]);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      onClick={handleClick}
      className={
        "block w-9 h-5 p-0.5 rounded-full transition-colors touch-none " + (value ? "bg-blue-500" : "bg-gray-400")
      }
    >
      <span
        className={"block w-4 h-4 rounded-full bg-white transition-transform " + (value ? "translate-x-4" : "")}
      ></span>
    </button>
  );
};
