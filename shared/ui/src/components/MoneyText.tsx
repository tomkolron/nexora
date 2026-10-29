import { Text, useBreakpointValue } from "@chakra-ui/react";

type MoneyTextProps = {
    amount: number;
    symbol: string;
    fontSize?: string;
    mobileFontSize?: string;
}

export default function MoneyText({ amount, symbol, fontSize, mobileFontSize }: MoneyTextProps) {return(
    <Text 
        fontWeight="semibold" 
        color={amount >= 0 ? 'green.500' : 'red.500'} 
        fontSize={useBreakpointValue({ base: mobileFontSize, lg: fontSize })}
        fontFamily="mono"
        letterSpacing="-0.025em"
    >
        {symbol}{numberWithCommas(Math.abs(Math.round(amount * 100) / 100))}
    </Text>
)}


function numberWithCommas(x: number) {
  return x.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}