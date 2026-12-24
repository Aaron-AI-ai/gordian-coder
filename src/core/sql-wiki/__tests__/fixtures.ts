import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const NS = "a.b.mapper.OrderMapper";

export const MAPPER = (body = "SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND ord_no = #{ordNo}"): string => `<?xml version="1.0"?>
<mapper namespace="${NS}">
  <select id="selectOrder" parameterType="a.b.P" resultType="a.b.R">
    ${body}
  </select>
  <delete id="deleteAll">DELETE FROM od_tbt_ord</delete>
</mapper>`;

export const SERVICE = `package a.b.service;

import a.b.mapper.OrderMapper;

@Service
public class OrderService {
    private final OrderMapper orderMapper;

    public R find(P p) {
        // orderMapper.deleteAll();
        return orderMapper.selectOrder(p);
    }

    public void batch(List<P> ps) {
        ps.forEach(orderMapper::selectOrder);
    }
}
`;

export function write(root: string, file: string, content: string): string {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf-8");
  return full;
}

export const XML_PG = "shop-online/src/main/resources/mapper/postgres/online/OrderMapper.xml";
export const XML_ORA = "shop-online/src/main/resources/mapper/oracle/online/OrderMapper.xml";
export const SERVICE_FILE = "shop-online/src/main/java/a/b/service/OrderService.java";

/** A two-dbms project with one caller. */
export function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlwiki-"));
  write(root, "settings.gradle", "rootProject.name = 'shop'\ninclude 'shop-online'\n");
  write(root, XML_PG, MAPPER());
  write(root, XML_ORA, MAPPER());
  write(root, SERVICE_FILE, SERVICE);
  return root;
}
