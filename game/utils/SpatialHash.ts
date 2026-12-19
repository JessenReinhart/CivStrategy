// Packed integer key constants: supports cell coordinates in [-1,048,576, +1,048,575]
// while staying well within JavaScript's 53-bit safe integer range (2^42 < 2^53).
const CELL_OFFSET = 0x100000;
const CELL_STRIDE = 0x200000;
const MAX_INTERNED_CELL_KEYS = 4096;

// Bounded string-key interning cache keyed by packed cell integer so hot-path
// `entity.setData('spatialKey', ...)` updates reuse existing `'cx,cy'` strings.
const internedCellKeys = new Map<number, string>();

function getInternedCellKey(cx: number, cy: number, numKey: number): string {
    let key = internedCellKeys.get(numKey);
    if (key !== undefined) return key;
    key = `${cx},${cy}`;
    if (internedCellKeys.size < MAX_INTERNED_CELL_KEYS) {
        internedCellKeys.set(numKey, key);
    }
    return key;
}

export class SpatialHash {
    private cellSize: number;
    private buckets: Map<number, Set<any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    private destroyTracked = new WeakSet<object>();
    private entityNumKeys = new WeakMap<object, number>();

    constructor(cellSize: number) {
        this.cellSize = Number.isFinite(cellSize) && cellSize > 0 ? cellSize : 1;
        this.buckets = new Map();
    }

    private packCell(cx: number, cy: number): number {
        return (cx + CELL_OFFSET) * CELL_STRIDE + (cy + CELL_OFFSET);
    }

    private parseStringKey(key: string): number | undefined {
        const comma = key.indexOf(',');
        if (comma === -1) return undefined;
        const cx = Number(key.slice(0, comma));
        const cy = Number(key.slice(comma + 1));
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) return undefined;
        return this.packCell(cx, cy);
    }

    private removeFromBucket(entity: any, numKey?: number) { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (numKey !== undefined) {
            const bucket = this.buckets.get(numKey);
            if (bucket) {
                bucket.delete(entity);
                if (bucket.size === 0) {
                    this.buckets.delete(numKey);
                }
            }
        }
        this.entityNumKeys.delete(entity);
    }

    private placeInCell(entity: any, cx: number, cy: number, numKey: number) { // eslint-disable-line @typescript-eslint/no-explicit-any
        let bucket = this.buckets.get(numKey);
        if (!bucket) {
            bucket = new Set();
            this.buckets.set(numKey, bucket);
        }
        bucket.add(entity);
        this.entityNumKeys.set(entity, numKey);
        entity.setData('spatialKey', getInternedCellKey(cx, cy, numKey));

        // Phaser groups forget destroyed entities automatically, but this index does not.
        // Own the same lifecycle without touching GameObject data after Phaser tears it down.
        if (typeof entity.once === 'function' && !this.destroyTracked.has(entity)) {
            this.destroyTracked.add(entity);
            entity.once('destroy', () => {
                this.removeFromBucket(entity, this.entityNumKeys.get(entity));
                this.destroyTracked.delete(entity);
            });
        }
    }

    public insert(entity: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const x = entity.x;
        const y = entity.y;
        const finite = Number.isFinite(x) && Number.isFinite(y);
        const cx = finite ? Math.floor(x / this.cellSize) : 0;
        const cy = finite ? Math.floor(y / this.cellSize) : 0;
        const numKey = this.packCell(cx, cy);
        let oldNumKey = this.entityNumKeys.get(entity);
        if (oldNumKey === undefined) {
            const oldStr = entity.getData('spatialKey');
            if (typeof oldStr === 'string') {
                oldNumKey = this.parseStringKey(oldStr);
            }
        }
        if (oldNumKey !== undefined && oldNumKey !== numKey) {
            this.removeFromBucket(entity, oldNumKey);
        }
        this.placeInCell(entity, cx, cy, numKey);
    }

    public remove(entity: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        let numKey = this.entityNumKeys.get(entity);
        if (numKey === undefined) {
            const oldStr = entity.getData('spatialKey');
            if (typeof oldStr === 'string') {
                numKey = this.parseStringKey(oldStr);
            }
        }
        this.removeFromBucket(entity, numKey);
        entity.setData('spatialKey', undefined);
    }

    public update(entity: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const x = entity.x;
        const y = entity.y;
        const finite = Number.isFinite(x) && Number.isFinite(y);
        const cx = finite ? Math.floor(x / this.cellSize) : 0;
        const cy = finite ? Math.floor(y / this.cellSize) : 0;
        const newNumKey = this.packCell(cx, cy);
        const oldNumKey = this.entityNumKeys.get(entity);

        // Fast path: entity is still tracked in the exact same cell (zero allocations).
        if (oldNumKey === newNumKey) {
            return;
        }

        // Single-pass cell migration: avoid redundant remove() + insert() key recomputation.
        if (oldNumKey !== undefined) {
            this.removeFromBucket(entity, oldNumKey);
        } else {
            const oldStr = entity.getData('spatialKey');
            if (typeof oldStr === 'string') {
                const parsed = this.parseStringKey(oldStr);
                if (parsed !== undefined && parsed !== newNumKey) {
                    this.removeFromBucket(entity, parsed);
                }
            }
        }
        this.placeInCell(entity, cx, cy, newNumKey);
    }

    /**
     * Zero-allocation query variant that clears and populates a caller-provided
     * scratch array. Callers should clear `out.length = 0` after consuming results
     * if the scratch array persists across frames.
     */
    public queryInto<T = any>(x: number, y: number, radius: number, out: T[]): T[] { // eslint-disable-line @typescript-eslint/no-explicit-any
        out.length = 0;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return out;
        const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;

        // Calculate integer range of cells to check; nested loop visits each cell strictly once.
        const startX = Math.floor((x - r) / this.cellSize);
        const endX = Math.floor((x + r) / this.cellSize);
        const startY = Math.floor((y - r) / this.cellSize);
        const endY = Math.floor((y + r) / this.cellSize);

        for (let cx = startX; cx <= endX; cx++) {
            const rowBase = (cx + CELL_OFFSET) * CELL_STRIDE + CELL_OFFSET;
            for (let cy = startY; cy <= endY; cy++) {
                const bucket = this.buckets.get(rowBase + cy);
                if (bucket) {
                    for (const entity of bucket) {
                        out.push(entity as T);
                    }
                }
            }
        }

        return out;
    }

    public query(x: number, y: number, radius: number): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any
        return this.queryInto(x, y, radius, []);
    }

    public clear(): void {
        this.buckets.clear();
        this.entityNumKeys = new WeakMap<object, number>();
    }
}
