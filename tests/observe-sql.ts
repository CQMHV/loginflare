/** Count prepared statements without retaining bound values such as session tokens. */
export function observeSql(db: D1Database) {
    const queries: string[] = [];
    const database = new Proxy(db, { get(target, key) {
        if (key === 'prepare') return (sql: string) => { queries.push(sql); return target.prepare(sql); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    return { queries, database };
}
