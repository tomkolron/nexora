import { Button, IconButton, Tooltip } from "@chakra-ui/react";
import { faBars, IconDefinition } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
export type SideMenuButtonProps = {
  isCollapsed: boolean;
  icon: IconDefinition;
  tooltip?: string;
  text: string;
  colorScheme: string;
  onClick: () => void;
}

export default function SideMenuButton({ isCollapsed, icon, tooltip, text, colorScheme, onClick }: SideMenuButtonProps) {
  return (
    isCollapsed ? (
    <Tooltip label={tooltip} placement="right">
        <IconButton
        aria-label="Side menu"
        colorScheme={colorScheme}
        variant="ghost"
        size="lg"
        width="full"
        onClick={onClick}
        icon={<FontAwesomeIcon icon={icon} />}
        />
    </Tooltip>
    ) : (
      <Button
        textAlign="left"
        aria-label="Side menu"
        leftIcon={<FontAwesomeIcon icon={icon} />}
        colorScheme={colorScheme}
        variant="ghost"
        width="full"
        mt={4}
        justifyContent="flex-start"
        onClick={onClick}
        size="lg"
      >
        {text}
      </Button>
    )
  );
}