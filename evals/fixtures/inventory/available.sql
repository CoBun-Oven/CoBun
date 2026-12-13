SELECT p.sku, p.stock - SUM(h.qty) AS available
FROM product p JOIN hold h ON h.sku = p.sku
GROUP BY p.sku ORDER BY p.sku;
