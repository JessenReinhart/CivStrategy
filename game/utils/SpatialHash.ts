// Packed integer key constants: supports cell coordinates in [-1,048,576, +1,048,575]
// while staying well within JavaScript's 53-bit safe integer range (2^42 < 2^53).
const CELL_OFFSET = 0x100000;
const CELL_STRIDE = 0x200000;

export class SpatialHash {
    private cellSize: number;
    private buckets: Map<number, Set<any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    private destroyTracked = new WeakSet<object>();
    private entityNumKeys = new WeakMap<object, number>();

    constructor(cellSize: number) {
        this.cellSize = cellSize;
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

    private getCellCoords(x: number, y: number): [number, number] {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return [0, 0];
        }
        return [Math.floor(x / this.cellSize), Math.floor(y / this.cellSize)];
    }

    private getNumKey(x: number, y: number): number {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return this.packCell(0, 0);
        }
        const cx = Math.floor(x / this.cellSize);
        const cy = Math.floor(y / this.cellSize);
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

    public insert(entity: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const [cx, cy] = this.getCellCoords(entity.x, entity.y);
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
        let bucket = this.buckets.get(numKey);
        if (!bucket) {
            bucket = new Set();
            this.buckets.set(numKey, bucket);
        }
        bucket.add(entity);
        this.entityNumKeys.set(entity, numKey);
        entity.setData('spatialKey', `${cx},${cy}`);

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
        const oldNumKey = this.entityNumKeys.get(entity);
        const newNumKey = this.getNumKey(entity.x, entity.y);

        // Fast path: entity is still tracked in the exact same cell (zero allocations).
        if (oldNumKey === newNumKey) {
            return;
        }

        this.remove(entity);
        this.insert(entity);
    }

    public query(x: number, y: number, radius: number): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
        const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
        const results: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any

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
                        results.push(entity);
                    }
                }
            }
        }

        return results;
    }
}
