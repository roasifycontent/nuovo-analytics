#!/usr/bin/env python3
"""Push supplier costs from the Balance Sheet Tracker ("2026" tab) to the Profit
page's online store, as the `sheet_costs` key (order number -> totals).

Usage:  sync-sheet-costs.py <values.json> [--dry]

<values.json> is the tab's cell values: either {"values": [[...], ...]} or a bare
list of rows, columns A..S. Blank rows may be present or missing.

Columns used:  B customer, C order number, M supplier, P cost ex VAT, Q VAT,
R total inc VAT. A supplier line with no order number belongs to the order above
it when the customer cell is blank or the same; a line for a different customer
with no order number is left out (it cannot be matched to a Shopify order).

The store secret is read from ~/.config/nuovo/profit-store.secret (never in git).
"""
import json, os, re, sys, urllib.request

URL = 'https://miegnvonrezibvnoadsy.supabase.co/rest/v1/rpc/'
KEY = 'sb_publishable_iyYIxQLg0kSOLL5AvMas0Q_UcccN9Ru'  # publishable; useless without the secret


def money(v):
    s = re.sub(r'[£,\s]', '', str(v or ''))
    try:
        return float(s)
    except ValueError:
        return None


def build(rows):
    out, skipped = {}, []
    last_order, last_cust = None, None
    for r in rows:
        r = list(r) + [''] * (19 - len(r))
        cust = str(r[1]).strip()
        order = re.sub(r'\D', '', str(r[2]).split('.')[0])
        if cust.upper() == 'TOTAL':
            break
        if order:
            last_order, last_cust = order, cust or last_cust
        elif cust and last_cust and cust.lower() != last_cust.lower():
            last_order, last_cust = None, cust   # a different customer with no order number
        ex = money(r[15])
        if ex is None:
            if str(r[12]).strip() and str(r[12]).strip() != '2025' and last_order:
                skipped.append((last_order, cust, str(r[12]).strip(), 'no GBP cost'))
            continue
        if not last_order:
            skipped.append(('', cust, str(r[12]).strip(), 'no order number'))
            continue
        vat = money(r[16]) or 0.0
        inc = money(r[17])
        if inc is None:
            inc = ex + vat
        o = out.setdefault(last_order, {'ex': 0.0, 'vat': 0.0, 'inc': 0.0, 'suppliers': [], 'lines': 0})
        o['ex'] += ex; o['vat'] += vat; o['inc'] += inc; o['lines'] += 1
        sup = str(r[12]).strip()
        if sup and sup not in o['suppliers']:
            o['suppliers'].append(sup)
    for o in out.values():
        o['ex'] = round(o['ex'], 2); o['vat'] = round(o['vat'], 2); o['inc'] = round(o['inc'], 2)
        o['suppliers'] = ', '.join(o['suppliers'])
    return out, skipped


def rpc(fn, body):
    body['p_secret'] = open(os.path.expanduser('~/.config/nuovo/profit-store.secret')).read().strip()
    req = urllib.request.Request(URL + fn, data=json.dumps(body).encode(),
                                 headers={'apikey': KEY, 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))


if __name__ == '__main__':
    data = json.load(open(sys.argv[1]))
    rows = data['values'] if isinstance(data, dict) else data
    costs, skipped = build(rows[1:])
    print(f'{len(costs)} orders with a supplier cost, total ex VAT £{sum(c["ex"] for c in costs.values()):,.2f}')
    for s in skipped:
        print('  left out:', s)
    if '--dry' in sys.argv:
        print(json.dumps(costs, indent=1))
    elif len(costs) < 20:
        sys.exit('Refusing to sync: fewer than 20 orders found, the input looks wrong.')
    else:
        print('saved at', rpc('profit_store_write', {'p_key': 'sheet_costs', 'p_value': costs, 'p_by': 'balance sheet sync'}))
