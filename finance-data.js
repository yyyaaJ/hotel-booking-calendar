// Pass the signed-in calendar's database and the modular Firebase Database SDK.
// Authorization is enforced by database.rules.json on every request.
export function financeData(db, {ref, get, set, push, query, orderByChild, startAt, endBefore}) {
  const at = path => ref(db, path);
  const read = async path => (await get(at(path))).val();
  const list = async source => (await get(source)).val() ?? {};
  function save(path, record, id) {
    if (id === undefined) return push(at(path), record);
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid record ID');
    return set(at(path + '/' + id), record);
  }
  function date(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)
      throw Error('Invalid calendar date');
    return value;
  }
  function earnings(month) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('Invalid month');
    return 'agoda_earnings/' + month;
  }
  return {
    async getVatRate() { return (await read('settings/vatRate')) ?? 7; },
    setVatRate(percent) {
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw Error('Invalid VAT percentage');
      return set(at('settings/vatRate'), percent);
    },
    getAgodaEarnings: month => read(earnings(month)),
    setAgodaEarnings(month, amount) {
      if (amount !== null && (!Number.isFinite(amount) || amount < 0)) throw Error('Invalid earnings');
      return set(at(earnings(month)), amount);
    },
    saveExpense(record,id) {
      date(record.date);
      return save('expenses',record,id);
    },
    getExpenses(from,to) {
      return list(query(at('expenses'),orderByChild('date'),startAt(date(from)),endBefore(date(to))));
    },
    saveClosure(record,id) {
      if (date(record.from) >= date(record.to)) throw Error('Invalid closure interval');
      return save('room_closures',record,id);
    },
    async getClosures(from,to) {
      date(from);
      const rows = await list(query(at('room_closures'),orderByChild('from'),endBefore(date(to))));
      return Object.fromEntries(Object.entries(rows).filter(([,row]) => row.to > from));
    }
  };
}
