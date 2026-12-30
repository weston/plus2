// Project the stickers of a 3×3, with its top layer part-way through a U turn.
const point = (x: number, y: number, z: number, a: number) =>
  [253 + 46 * (x * Math.cos(a) - z * Math.sin(a)),
   165 + 41 * y + 21 * (x * Math.sin(a) + z * Math.cos(a))];

function layer(row: number, angle: number) {
  const face = (name: 'top' | 'left' | 'right', x: number, y: number, z: number, colors: string[]) => {
    const [px, py] = point(x, y, z, angle);
    const [ux, uy] = point(x + (name === 'right' ? 0 : 1), y, z + (name === 'right' ? -1 : 0), angle);
    const [vx, vy] = point(x, y + (name === 'top' ? 0 : 1), z + (name === 'top' ? 1 : 0), angle);
    return <g transform={`matrix(${ux-px} ${uy-py} ${vx-px} ${vy-py} ${px} ${py})`}>
      {colors.map((color, i) => <g key={i} transform={`translate(${i%3},${Math.floor(i/3)})`}>
        <rect x="-.02" y="-.02" width="1.04" height="1.04" rx=".12" fill="#12131b" />
        <rect x=".054" y=".048" width=".892" height=".89" rx=".13" fill={color} />
        <path d="M.09.31V.21Q.09.087.21.087H.77" fill="none" stroke="white" opacity=".36" strokeWidth=".045" />
      </g>)}
    </g>;
  };
  const ice = '#f5f1df', gold = '#ffbf40', blue = '#808df8', jade = '#57d6af';
  return <g key={row}>
    {face('top', -1.5,row - 1.5,-1.5, row === 0 ? [ice,ice,ice, ice,ice,ice, ice,ice,ice] : Array(9).fill('#252b3a'))}
    {face('left', -1.5,row - 1.5,1.5, row === 0 ? [jade,jade,jade] : [gold,gold,gold])}
    {face('right', 1.5,row - 1.5,1.5, row === 0 ? [gold,gold,gold] : [blue,blue,blue])}
  </g>;
}

export function RaceArt() {
  return <svg className="race-art" viewBox="0 0 440 340" aria-hidden="true" fill="none">
    <g transform="rotate(-12 253 169)">
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M12 132h187m-167 64h179M85 88h276m-242 153h286M327 158h99" opacity=".15" />
        <path d="M47 119h132M8 183h46m12 0h82m-61 44h78m210-108h31" strokeWidth="3" opacity=".7" />
        <path d="M112 102h121M35 154h165m-134 76h10m25 25h93m175-52h20" strokeWidth="6" opacity=".3" />
      </g>
      {layer(2, .70)}
      {layer(1, .70)}
      <g transform="translate(0 -9)">{layer(0, 1.02)}</g>
    </g>
    <path fill="currentColor" d="M118 58q1 13 14 15-13 1-14 14-1-13-14-14 13-2 14-15Zm225 190q1 18 18 20-17 2-18 20-2-18-19-20 17-2 19-20Z" />
    <path fill="#abb4ff" d="M363 45h4v18h-4zM356 52h18v4h-18zM115 262h3v13h-3zM110 267h13v3h-13z" />
  </svg>;
}

