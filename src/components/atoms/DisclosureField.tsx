import { useCallback, useId } from "react";
import { useLocalStorageAdopter } from "../../hooks/localStorage";
import iconDropdown from "../../assets/icons/dropdown.svg";

interface Props {
  label: string;
  storageKey: string;
  /** Used until the user opens or closes this. */
  defaultOpen?: boolean;
  children: React.ReactNode;
}

/**
 * Children are kept mounted while this is closed.
 */
export const DisclosureField: React.FC<Props> = ({ label, storageKey, defaultOpen = false, children }) => {
  const id = useId();
  const [chosen, setChosen] = useLocalStorageAdopter<{ open?: boolean }>({
    key: storageKey,
    version: "1",
    initialValue: {},
    duration: 0,
  });
  const open = chosen.open ?? defaultOpen;
  const handleClick = useCallback(() => setChosen({ open: !open }), [open, setChosen]);

  return (
    <div className="border-t border-gray-400 pt-1">
      <button
        type="button"
        className="w-full py-1 flex items-center justify-between text-left font-semibold hover:bg-gray-200"
        aria-expanded={open}
        aria-controls={id}
        onClick={handleClick}
      >
        {label}
        <img src={iconDropdown} alt="" className={"w-4 h-4 " + (open ? "rotate-180" : "")} />
      </button>
      <div id={id} className={open ? "py-1 flex flex-col gap-2" : "hidden"}>
        {children}
      </div>
    </div>
  );
};
