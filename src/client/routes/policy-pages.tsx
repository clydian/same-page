import { NavLink, Link } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import { PricingDocument } from "./pricing-document";
import "./policy-pages.css";

const kinds = ["pricing", "terms", "refunds"] as const;
const paddleBuyerTerms = "https://www.paddle.com/legal/buyer-terms";
const paddleRefundPolicy = "https://www.paddle.com/legal/refund-policy";
const paddleSupport = "https://paddle.net/";
const supportEmail = "admin@clyapps.com";

export default function PolicyPage({ kind }: { kind: typeof kinds[number] }) {
  const t = useMessages("common");
  return <div className="privacy-page policy-page">
    <TaskHeader title={t(kind)} backTo="/" />
    {kind === "pricing" ? <PricingDocument /> : <PolicyDocument kind={kind} />}
  </div>;
}

/* eslint-disable i18n/product-copy -- The policy documents have complete Chinese and English editions. */
function PolicyDocument({ kind }: { kind: "terms" | "refunds" }) {
  const { locale } = useAppLocale();
  const t = useMessages("common");
  const zh = locale.startsWith("zh");
  const title = kind === "terms" ? (zh ? "服务条款" : "Terms of service") : (zh ? "取消与退款" : "Cancellation and refunds");
  return <main className="privacy-document policy-document" lang={zh ? "zh-Hans" : "en"}>
    <header className="privacy-document__header">
      <p className="eyebrow">合谱 · Same Page</p>
      <h2 className="policy-title">{title}</h2>
    </header>
    <nav className="policy-nav" aria-label={zh ? "价格与政策" : "Pricing and policies"}>
      {kinds.map(path => <NavLink key={path} to={"/" + path}>{t(path)}</NavLink>)}
      <Link to="/privacy">{t("privacy")}</Link>
    </nav>
    {kind === "terms" ? <Terms zh={zh} /> : <Refunds zh={zh} />}
    <section>
      <h2>{zh ? "联系支持" : "Contact support"}</h2>
      <p>{zh ? "合谱负责产品和云盘支持。" : "Same Page provides product and drive support. "}<a href={"mailto:" + supportEmail}>{supportEmail}</a></p>
      <p>{zh ? "付款、发票和退款由 Paddle 处理。" : "Paddle handles payments, invoices, and refunds. "}<a href={paddleSupport}>{zh ? "联系 Paddle 买家支持" : "Contact Paddle buyer support"}</a></p>
    </section>
    <Link className="privacy-document__home" to="/" state={{ home: true }}>{zh ? "返回产品首页" : "Back to the homepage"}</Link>
  </main>;
}

function Terms({ zh }: { zh: boolean }) {
  return <>
    <section>
      <h2>{zh ? "服务与使用范围" : "Service and permitted use"}</h2>
      {zh ? <>
        <p>合谱是为合唱排练设计的乐谱云盘，提供 PDF 阅读、共享与个人笔记、离线准备、笔记 PDF 导出和已有 MusicXML 播放。请只上传、分享和使用你有权处理的内容，并遵守云盘权限及适用法律。</p>
        <p>上传不会转移内容所有权。你授权合谱在提供所需存储、显示、同步和分享功能的范围内处理内容。云盘拥有者无权查看未分享的个人笔记。退出或被移除后，云盘访问与同步权限可能停止，已经下载到设备的副本无法即时收回。</p>
        <p>请保管好登录凭据和邀请码，并保留重要原始文件。本机草稿须同步后才会进入云端。请勿绕过认证、权限或额度，或访问未授权数据。</p>
      </> : <>
        <p>Same Page is a score drive for choir rehearsals. It offers PDF reading, shared and personal notes, offline preparation, annotated PDF export, and playback of existing MusicXML. Upload, share, and use only content you have the right to handle. Respect drive permissions and applicable law.</p>
        <p>You keep ownership of your content. You authorize Same Page to process it to provide requested storage, display, syncing, and sharing. Drive owners cannot see personal notes that have not been shared. Leaving or being removed may cut off cloud access and syncing. Downloads already on a device cannot be immediately recalled.</p>
        <p>Keep your sign-in credentials and invite codes safe, and keep copies of important originals. Local drafts reach the cloud after syncing. Do not bypass sign-in, permissions, or quotas, or access data without permission.</p>
      </>}
    </section>
    <section>
      <h2>{zh ? "Free、Go 与 Plus 云盘方案" : "Free, Go and Plus drive plans"}</h2>
      {zh ? <>
        <p>新建 Free 云盘默认有 50 MB 存储、10 份当前乐谱和 5 位成员（含拥有者），无固定到期日。已有云盘以实际配置为准。Go 为一个已有云盘提供 5 GB 存储和 25 位成员，Plus 提供 25 GB 存储和 100 位成员。两档的乐谱数量受存储容量限制。<Link to="/pricing">查看方案</Link></p>
        <p>已加入符合条件的 Free 云盘的成员可为云盘购买 Go 或 Plus。已有一次付费 Go 的云盘由拥有者安排接续 Plus。权益归云盘，账单归付款人，成员权限保持原样。Paddle 是付费方案的授权转售方，也是交易的登记商户（Merchant of Record），负责结账、收款、发票和退款。合谱提供云盘服务。购买适用 <a href={paddleBuyerTerms}>Paddle 买家条款</a>。</p>
        <p>Go 和 Plus 均一次付费使用一年，不会自动扣款。提前续买从当前有效期末接续。已有 Go 一次性付费期时，购买的 Plus 从已有已付期末开始。在没有有效或已排期的付费期时，购买从付款完成时起算。</p>
        <p>Paddle 按账单地址核价。中国大陆 Go 为 ¥99、Plus 为 ¥399，其他地区基础价为 Go US$19、Plus US$79，税费另计。结账时请核对合计。<Link to="/refunds">查看取消与退款政策</Link></p>
        <p>原自动续费订阅仍按原订单条款执行，付款人可以在下次扣款前取消。</p>
      </> : <>
        <p>A new Free drive includes 50 MB of storage, 10 current scores, and 5 members including its owner. It has no fixed expiry. Existing drives keep their configured limits. Go provides 5 GB and up to 25 members for one drive. Plus provides 25 GB and up to 100 members. Storage limits how many scores either plan can hold. <Link to="/pricing">View plans</Link></p>
        <p>Members of eligible Free drives can buy Go or Plus for their drive. With a paid one-time Go term in place, the drive owner can schedule Plus. The plan applies to the drive, billing stays with the payer, and member permissions stay in place. Paddle is the authorized reseller and merchant of record. It handles checkout, payments, invoices, and refunds. Same Page provides the drive service. Purchases are subject to the <a href={paddleBuyerTerms}>Paddle Buyer Terms</a>.</p>
        <p>One payment covers a year of Go or Plus. There are no automatic charges. Buying early extends the current term. When a drive has a paid one-time Go term, a Plus purchase starts at the end of the existing paid term. With no current or scheduled paid term, the year starts when payment completes.</p>
        <p>Paddle sets the price using the billing address. In mainland China, Go is CNY 99 and Plus is CNY 399. The base prices elsewhere are USD 19 for Go and USD 79 for Plus. Taxes are additional. Review the total at checkout. <Link to="/refunds">View the cancellation and refund policy</Link></p>
        <p>Existing auto-renewing subscriptions follow the original order terms. The payer can cancel before the next charge.</p>
      </>}
    </section>
    <section id="expiry">
      <h2>{zh ? "付费权益何时结束" : "When paid benefits end"}</h2>
      {zh ? <p>没有有效付费期时，云盘恢复购买前额度。全额退款只撤销该笔一次性订单对应的期间。原订阅正常期末取消时，当期有效权益保留。额度降低可能暂时阻止新增文件、乐谱或成员，已有内容和成员会保留。<Link to="/privacy">查看隐私政策</Link></p>
        : <p>With no valid paid term, the drive returns to its previous limits. A full refund removes only the term covered by that one-time purchase. Canceling an existing subscription at term end preserves its valid benefits until then. Lower limits may block new files, scores, or members. Existing content and memberships are retained. <Link to="/privacy">View the privacy policy</Link></p>}
    </section>
  </>;
}

function Refunds({ zh }: { zh: boolean }) {
  return <>
    <section>
      <h2>{zh ? "一次性购买与原订阅" : "One-time purchases and existing subscriptions"}</h2>
      {zh ? <p>Go 和 Plus 一次性购买到期不会扣款。原自动续费订阅的付款人仍可从合谱账户中的账单、Paddle 收据或订阅邮件管理续费。期末取消停止下一期扣款，本期权益保留。退出云盘后仍可管理自己的账单。</p>
        : <p>One-time Go and Plus purchases do not charge you at expiry. Payers with an existing auto-renewing subscription can manage renewal from billing in their Same Page account, a Paddle receipt, or a subscription email. Canceling at term end stops the next charge and keeps current benefits until then. Payers can still manage their own bills after leaving a drive.</p>}
    </section>
    <section>
      <h2>{zh ? "申请退款" : "Request a refund"}</h2>
      {zh ? <>
        <p>请用结账邮箱，从 Paddle 收据、客户门户或 <a href={paddleSupport}>Paddle 买家支持</a>提交退款申请。Paddle 按<a href={paddleRefundPolicy}>退款政策</a>及适用法律处理。法定消费者权利继续适用。退款结果、返款和续费状态请在 Paddle 分别核对。</p>
        <p>全额退款会撤销对应的付费期。其他已付期间仍有效，额度变化不会自动删除已有乐谱或成员。<Link to="/terms#expiry">查看权益结束后的安排</Link></p>
      </> : <>
        <p>Use your checkout email to request a refund through your Paddle receipt, the customer portal, or <a href={paddleSupport}>Paddle buyer support</a>. Paddle handles requests under its <a href={paddleRefundPolicy}>refund policy</a> and applicable law. Your statutory consumer rights still apply. Check the refund decision, return of funds, and renewal status separately in Paddle.</p>
        <p>A full refund removes the corresponding paid term. Other paid terms remain valid. Changes to drive limits do not automatically delete existing scores or members. <Link to="/terms#expiry">See what happens when paid benefits end</Link></p>
      </>}
    </section>
  </>;
}
