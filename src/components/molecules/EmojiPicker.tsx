import { Suspense, lazy } from "react";
import { useTranslation } from "react-i18next";
import { EmojiData } from "../../models/document";
import { loadEmojiPicker } from "../../lazyModules";
import { ErrorBoundary } from "../atoms/ErrorBoundary";
import { OutsideObserver } from "../atoms/OutsideObserver";

const LazyEmojiPicker = lazy(loadEmojiPicker);

interface Props {
  onEmojiSelect?: (val: EmojiData) => void;
  onClose?: () => void;
}

export const EmojiPicker: React.FC<Props> = ({ onEmojiSelect, onClose }) => {
  return (
    <ErrorBoundary fallback={<EmojiPickerError onClose={onClose} />}>
      <Suspense fallback={<div>Loading...</div>}>
        <LazyEmojiPicker onEmojiSelect={onEmojiSelect} onClose={onClose} />
      </Suspense>
    </ErrorBoundary>
  );
};

const EmojiPickerError: React.FC<Pick<Props, "onClose">> = ({ onClose }) => {
  const { t } = useTranslation();
  return (
    <OutsideObserver onClick={() => onClose?.()}>
      <p role="alert" className="w-60 p-2 border rounded-xs bg-white text-red-500">
        {t("emoji_picker.load_error")}
      </p>
    </OutsideObserver>
  );
};
