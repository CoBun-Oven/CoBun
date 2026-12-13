CREATE TABLE product(sku TEXT PRIMARY KEY, stock INTEGER, minimum INTEGER);
CREATE TABLE hold(sku TEXT, qty INTEGER, state TEXT);
