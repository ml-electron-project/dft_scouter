// A fixed-size occupancy histogram bounds memory independently of atom count.
// Distances are normal to lattice planes, including for oblique cells.
export function vacuumDetector(cell: number[][]) {
  const bins = 512
  const occupied = cell.map(() => new Uint8Array(bins))
  const lengths = cell.map((_, i) => {
    const a = cell[(i+1)%3], b = cell[(i+2)%3]
    const n = [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
    return Math.abs(cell[i].reduce((sum,x,j) => sum+x*n[j],0)) / Math.hypot(...n)
  })
  return {
    add(point: number[]) {
      point.forEach((x,i) => { occupied[i][Math.floor((x-Math.floor(x))*bins)%bins] = 1 })
    },
    slab() {
      const gaps = occupied.map((axis,i) => {
        const start = axis.indexOf(1)
        if (start < 0) return 0
        let run = 0, longest = 0
        for (let j=1; j<=bins; j++) {
          run = axis[(start+j)%bins] ? 0 : run+1
          longest = Math.max(longest,run)
        }
        return longest/bins*lengths[i]
      })
      const candidates = gaps.map((gap,i) => gap >= 8 && gap >= .35*lengths[i] ? i : -1).filter(i=>i>=0)
      if (candidates.length === 1) return {axis:candidates[0], gap:gaps[candidates[0]]}
    }
  }
}
