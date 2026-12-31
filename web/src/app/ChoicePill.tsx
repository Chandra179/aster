type Props = {
  children: string;
  selected: boolean;
  onClick: () => void;
};

export default function ChoicePill({ children, selected, onClick }: Props) {
  return (
    <button
      type="button"
      className="choice-pill"
      aria-pressed={selected}
      onClick={onClick}
    >
      <span>{children}</span>
      {/* Reserve the semibold width so toggling a pill never shifts its neighbors. */}
      <span aria-hidden="true">{children}</span>
    </button>
  );
}
