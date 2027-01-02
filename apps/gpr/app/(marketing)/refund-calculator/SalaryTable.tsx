/**
 * The salary examples as a real table: three columns that fit a 320px phone
 * with shorter headings there, no sideways scrolling.
 */
export function SalaryTable({
  labelledBy,
  head,
  rows,
}: {
  /** Id of the heading that names the table. */
  labelledBy: string;
  /** [heading, short heading on phones] */
  head: Array<[string, string]>;
  rows: Array<[string, string, string]>;
}) {
  return (
    <div className="mk-table-wrap">
      <table className="mk-table mk-calc-table" aria-labelledby={labelledBy}>
        <thead>
          <tr>
            {head.map(([long, short]) => (
              <th key={long} scope="col">
                <span className="mk-calc-th-long">{long}</span>
                <span className="mk-calc-th-short">{short}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([salary, share, refund]) => (
            <tr key={salary}>
              <th scope="row">{salary}</th>
              <td>{share}</td>
              <td>
                <strong>{refund}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
