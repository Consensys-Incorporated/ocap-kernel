export const Select = ({
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>): React.ReactElement => {
  return (
    <select
      className="flex items-center h-9 px-3 rounded border border-border-default text-sm bg-background-default text-text-default cursor-pointer transition-colors hover:bg-background-hover focus:outline-none focus:ring-2 focus:ring-primary-default"
      {...props}
    />
  );
};
