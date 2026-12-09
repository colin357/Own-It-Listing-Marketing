import type { Listing, LoanOfficer } from "./types";
import { formatOpenHouse, formatPrice, fullAddress, paymentInfo, streetLine } from "./format";
import { programOptions } from "./mortgage";
import { activeConcession, concessionSentence } from "./concessions";
import { factsLine, highlightList, lines, type Email } from "./emails";

/**
 * The Spanish kit emails (kit page with ?lang=es). Same six emails as
 * buildEmails, written in natural Spanish rather than word for word. Friends
 * and family get "tú"; buyers, neighbors and agents get "usted".
 * Called from buildEmails inside withLang("es"), so the shared helpers
 * (statsLine, paymentInfo, concessionSentence…) already return Spanish.
 */

function signature(l: Listing): string {
  return lines("Saludos,", l.agent.name, [l.agent.brokerage, l.agent.phone].filter(Boolean).join(" | "));
}

function loLine(lo: LoanOfficer): string {
  const reach = [lo.phone, lo.email].filter(Boolean).join(" o ");
  return `${lo.name} (NMLS #${lo.nmls}) de ${lo.company}${reach ? `, ${reach}` : ""}`;
}

export function buildEmailsEs(l: Listing, lo: LoanOfficer, url = l.listingUrl): Email[] {
  const street = streetLine(l);
  const sold = l.status === "just-sold";
  const pending = l.status === "under-contract";
  const active = !sold && !pending;
  const featured = l.status === "featured";
  const newBuild = l.status === "new-construction";
  const notNew = featured || newBuild;
  const oh = formatOpenHouse(l);
  const pay = paymentInfo(l, lo);
  const programs = active ? programOptions(l, lo) : null;
  const link = url ? `Vea todas las fotos y detalles: ${url}` : null;
  const apply = lo.applyUrl ? `Obtenga su preaprobación en línea: ${lo.applyUrl}` : null;
  const c = activeConcession(l);
  const credit = c ? concessionSentence(c) : null;
  const emails: Email[] = [];

  const statusWord =
    l.status === "coming-soon"
      ? "Próximamente"
      : l.status === "price-improved"
        ? "Nuevo precio"
        : featured
          ? "Casa destacada"
          : newBuild
            ? "Nueva construcción"
            : "Recién listada";

  // 1. Friends, family and past clients.
  emails.push({
    id: "sphere",
    label: sold ? "Anuncio de casa vendida" : notNew ? "Anuncio de propiedad" : "Anuncio de nueva propiedad",
    audience: "Amigos, familia y clientes anteriores",
    subject: sold ? `Vendida: ${street}, ${l.city}` : pending ? `Bajo contrato: ${street}, ${l.city}` : `${statusWord}: ${street}, ${l.city}`,
    body: lines(
      "Hola [Nombre]:",
      "",
      sold
        ? `¡Me da mucho gusto contarte que ${fullAddress(l)} ya está vendida! Gracias a todos los que la compartieron y me recomendaron.`
        : pending
          ? `Una actualización rápida: ${fullAddress(l)} ya está bajo contrato. Si tú o alguien que conoces buscaba algo parecido, con gusto te ayudo a encontrar la siguiente.`
          : newBuild
            ? `Quería asegurarme de que vieras esta casa de nueva construcción en ${fullAddress(l)}, a un precio de ${formatPrice(l.price)}.`
            : featured
              ? `Quería asegurarme de que tuvieras en cuenta ${fullAddress(l)}. Su precio es de ${formatPrice(l.price)}.`
              : `Acabo de poner a la venta ${fullAddress(l)}, a un precio de ${formatPrice(l.price)}, y quería que fueras de los primeros en saberlo.`,
      "",
      factsLine(l),
      active && highlightList(l) ? `\nAlgunos detalles destacados:\n${highlightList(l)}` : null,
      credit ? `\n${credit}` : null,
      active && oh ? `\nCasa abierta: ${oh}` : null,
      active && link ? `\n${link}` : null,
      "",
      active
        ? "Si conoces a alguien a quien le pueda interesar, te agradecería mucho que le compartieras este correo. Una recomendación tuya es el mejor cumplido que puedo recibir."
        : "Si tú o alguien que conoces está pensando en comprar o vender este año, con gusto te ayudo. Solo responde a este correo.",
      "",
      signature(l),
    ),
  });

  // 2. The neighborhood.
  emails.push({
    id: "neighbors",
    label: sold ? "Recién vendida en su vecindario" : "Carta para vecinos",
    audience: "Propietarios cerca de la propiedad",
    subject: sold
      ? `Se vendió una casa cerca de usted: ${street}`
      : newBuild
        ? "Una casa nueva en su vecindario está a la venta"
        : featured
          ? "Una casa en su vecindario está a la venta"
          : "Una casa en su vecindario acaba de salir al mercado",
    body: lines(
      "Estimado vecino:",
      "",
      sold
        ? `Quería avisarle que acabo de vender ${street} en su vecindario. Las casas de la zona están recibiendo mucho interés de compradores en este momento.`
        : notNew
          ? `Quería avisarle que ${street}${newBuild ? ", una casa de nueva construcción," : ""} en su vecindario está a la venta, a un precio de ${formatPrice(l.price)}.`
          : `Quería avisarle que acabo de poner a la venta ${street} en su vecindario, a un precio de ${formatPrice(l.price)}.`,
      "",
      factsLine(l),
      active && oh ? `\nLo invito a pasar a la casa abierta: ${oh}.` : null,
      "",
      active
        ? "Muchas veces los vecinos conocen a alguien a quien le encantaría vivir cerca, como un amigo, un familiar o un compañero de trabajo. Si alguien le viene a la mente, le agradecería mucho que me lo recomendara."
        : null,
      "",
      "¿Le gustaría saber cuánto podría valer su casa en el mercado actual? Con gusto le preparo un reporte del valor de su casa, gratis y sin compromiso. Solo responda a este correo.",
      "",
      signature(l),
    ),
  });

  if (active) {
    // 3. Other agents with buyers.
    emails.push({
      id: "agents",
      label: "Traiga a sus compradores",
      audience: "Agentes de su oficina y su red",
      subject: `${featured ? "Casa destacada" : newBuild ? "Nueva construcción" : "Nueva propiedad"}: ${street}, ${l.city} | ${formatPrice(l.price)}`,
      body: lines(
        "Hola [Nombre]:",
        "",
        notNew
          ? `Tengo ${newBuild ? "una casa de nueva construcción" : "una propiedad"} que podría ser ideal para alguno de sus compradores: ${fullAddress(l)}.`
          : `Tengo una nueva propiedad que podría ser ideal para alguno de sus compradores: ${fullAddress(l)}.`,
        "",
        factsLine(l),
        l.lotSize ? `Terreno: ${l.lotSize}` : null,
        l.yearBuilt ? `Año de construcción: ${l.yearBuilt}` : null,
        highlightList(l, 4) ? `\n${highlightList(l, 4)}` : null,
        credit ? `\n${credit}` : null,
        oh ? `\nCasa abierta: ${oh}` : null,
        link ? `\n${link}` : null,
        "",
        "Visitas: [cómo agendar, por ejemplo ShowingTime o llámeme / envíeme un mensaje]",
        "",
        `Los compradores que todavía necesiten una preaprobación pueden comunicarse con mi socio hipotecario ${loLine(lo)}. Normalmente la tiene lista rápido para que su oferta esté preparada.`,
        "",
        "Con gusto respondo cualquier pregunta.",
        "",
        signature(l),
      ),
    });

    // 4. Open house, or a private showing when none is scheduled.
    emails.push(
      oh
        ? {
            id: "open-house",
            label: "Invitación a la casa abierta",
            audience: "Compradores, conocidos y vecinos",
            subject: `Está invitado: casa abierta en ${street}, ${oh}`,
            body: lines(
              "Hola [Nombre]:",
              "",
              `Voy a tener una casa abierta en ${fullAddress(l)} y me encantaría que pasara a verla.`,
              "",
              `Cuándo: ${oh}`,
              `Dónde: ${fullAddress(l)}`,
              "",
              factsLine(l),
              highlightList(l, 4) ? `\n${highlightList(l, 4)}` : null,
              credit ? `\n${credit}` : null,
              "",
              `Mi socio hipotecario ${lo.name} puede responder sus preguntas sobre financiamiento o calcular números para usted. Puede traer a quien guste; respóndame para saber que viene.`,
              "",
              signature(l),
            ),
          }
        : {
            id: "showing",
            label: "Invitación a una visita privada",
            audience: "Compradores con los que trabaja",
            subject: `¿Le gustaría una visita privada a ${street}?`,
            body: lines(
              "Hola [Nombre]:",
              "",
              `${notNew ? `${newBuild ? "Una casa de nueva construcción" : "Una casa"} que tengo a la venta me hizo pensar en usted` : "Acaba de salir al mercado una casa que me hizo pensar en usted"}: ${fullAddress(l)}, a un precio de ${formatPrice(l.price)}.`,
              "",
              factsLine(l),
              highlightList(l, 4) ? `\n${highlightList(l, 4)}` : null,
              credit ? `\n${credit}` : null,
              link ? `\n${link}` : null,
              "",
              "¿Le gustaría verla en persona? Respóndame con un par de horarios que le funcionen y le agendo una visita privada.",
              "",
              signature(l),
            ),
          },
    );

    // 5. Financing spotlight, co-branded with the loan officer.
    if (programs || pay) {
      const rows = programs?.scenarios
        .filter((s, _, all) => s.id !== "conv-20" || !all.some((o) => o.id === "conv-low"))
        .map((s) => {
          const y1 = s.concession?.schedule[0];
          const year1 = y1 ? ` (${formatPrice(Math.round(y1.total))}/mes el primer año con la reducción ${s.concession!.type})` : "";
          return `• ${s.name} con ${s.detail}: alrededor de ${formatPrice(Math.round(s.total))}/mes*${year1}, ${formatPrice(Math.round(s.cashToClose))} aprox. para el cierre`;
        });
      emails.push({
        id: "financing",
        label: "Opciones de financiamiento",
        audience: "Compradores, sobre todo de primera vivienda",
        subject: `Lo que necesita para ser dueño de ${street}`,
        body: lines(
          "Hola [Nombre]:",
          "",
          `Si se ha preguntado cuánto costaría realmente ser dueño de ${street}, mi socio hipotecario ${lo.name} y yo hicimos los números.`,
          "",
          `Precio: ${formatPrice(l.price)}`,
          credit,
          rows?.length ? `\n${rows.join("\n")}` : pay ? `\nCapital e intereses estimados: ${pay.label}` : null,
          "",
          "Muchos compradores se sorprenden al saber que no necesitan 20% de pago inicial. El mejor primer paso es una preaprobación rápida, para que conozca su presupuesto antes de enamorarse de una casa.",
          "",
          `Comuníquese con ${loLine(lo)}.`,
          apply,
          "",
          signature(l),
          "",
          programs ? `*${programs.disclaimer}` : pay ? pay.disclaimer : null,
          `${lo.name} NMLS #${lo.nmls} | ${lo.company}${lo.companyNmls ? ` NMLS #${lo.companyNmls}` : ""} | Igualdad de Oportunidades en la Vivienda`,
          lo.disclaimer,
        ),
      });
    }

    // 6. Reply to someone who asked about the listing.
    emails.push({
      id: "inquiry",
      label: "Respuesta a un comprador interesado",
      audience: "Alguien que preguntó por la casa",
      subject: `Re: ${street}`,
      body: lines(
        "Hola [Nombre]:",
        "",
        `¡Gracias por su interés en ${fullAddress(l)}! Aquí están los detalles:`,
        "",
        factsLine(l),
        highlightList(l, 4) ? `\n${highlightList(l, 4)}` : null,
        credit ? `\n${credit}` : null,
        oh ? `\nCasa abierta: ${oh}` : null,
        link ? `\n${link}` : null,
        "",
        "Con gusto se la muestro. ¿Qué día y hora le funcionan mejor esta semana?",
        "",
        `Si todavía no tiene una preaprobación, le recomiendo hablar con mi socio hipotecario ${loLine(lo)}. Así sabrá con certeza su presupuesto y cualquier oferta será más fuerte.`,
        apply,
        "",
        signature(l),
      ),
    });
  }

  return emails;
}
